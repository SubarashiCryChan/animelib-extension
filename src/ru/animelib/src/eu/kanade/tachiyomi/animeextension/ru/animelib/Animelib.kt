package eu.kanade.tachiyomi.animeextension.ru.animelib

import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.util.Base64
import android.widget.Toast
import androidx.preference.EditTextPreference
import androidx.preference.ListPreference
import androidx.preference.MultiSelectListPreference
import androidx.preference.PreferenceCategory
import androidx.preference.PreferenceScreen
import androidx.preference.SwitchPreferenceCompat
import aniyomi.lib.playlistutils.PlaylistUtils
import app.cash.quickjs.QuickJs
import eu.kanade.tachiyomi.animesource.ConfigurableAnimeSource
import eu.kanade.tachiyomi.animesource.model.AnimeFilterList
import eu.kanade.tachiyomi.animesource.model.AnimesPage
import eu.kanade.tachiyomi.animesource.model.Hoster
import eu.kanade.tachiyomi.animesource.model.Hoster.Companion.toHosterList
import eu.kanade.tachiyomi.animesource.model.SAnime
import eu.kanade.tachiyomi.animesource.model.SEpisode
import eu.kanade.tachiyomi.animesource.model.Track
import eu.kanade.tachiyomi.animesource.model.Video
import eu.kanade.tachiyomi.network.GET
import eu.kanade.tachiyomi.network.HttpException
import eu.kanade.tachiyomi.network.await
import eu.kanade.tachiyomi.network.awaitSuccess
import keiyoushi.annotation.AnimiruOnly
import keiyoushi.annotation.Source
import keiyoushi.source.AniSource
import keiyoushi.source.model.Related
import keiyoushi.source.model.SAnimeUpdate
import keiyoushi.source.stream.StreamInterceptor
import keiyoushi.utils.UrlUtils
import keiyoushi.utils.bodyString
import keiyoushi.utils.getPreferencesLazy
import keiyoushi.utils.parallelCatchingFlatMap
import keiyoushi.utils.parseAs
import keiyoushi.utils.tryParse
import keiyoushi.utils.useAsJsoup
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.FormBody
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.ConcurrentHashMap

@Source
abstract class Animelib :
    AniSource(),
    ConfigurableAnimeSource {

    override val supportsLatest = true

    private val domain: String
        get() = baseUrl.toHttpUrl().host

    private val apiSite = "https://hapi.hentaicdn.org"
    private val apiUrl = "$apiSite/api"

    // Some deployments use different cover hosts — include both common ones
    private val coverDomains = listOf("cover.hentaicdn.org", "cover.imglib.info")
    private val cdnDomains = listOf("video1.cdnlibs.org", "api.cdnlibs.org")
    private val defaultCoverDomain = coverDomains[0]

    private val playlistUtils by lazy { PlaylistUtils(client, headers) }

    // The API sends microseconds ("2026-12-20T15:13:11.000000Z"); parse up to the seconds in UTC.
    private val dateTimeFormatter by lazy {
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.ROOT).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
    }

    private val animeIds = ConcurrentHashMap<String, Int>()

    @Volatile
    private var tokenPreference: EditTextPreference? = null

    private val tokenEpochLock = Any()

    // One snapshot of the token preference and its revision epoch. A logical request captures
    // it once before dispatch and carries it as a request tag, so Authorization and the
    // subsequent observation always refer to the same revision.
    private data class TokenSnapshot(val token: String, val epoch: Long)

    // Track has no headers of its own (Video.kt), so subtitle requests on api.cdnlibs.org
    // go through AniSource's stream proxy, which adds the required Referer.
    override val streamInterceptors: List<StreamInterceptor> = listOf(
        object : StreamInterceptor {
            override fun handles(url: HttpUrl): Boolean = url.host == SUBTITLE_HOST

            override fun intercept(chain: Interceptor.Chain): Response = chain.proceed(
                chain.request().newBuilder()
                    .header("Referer", "$baseUrl/")
                    .build(),
            )
        },
    )

    companion object {
        private const val PREF_QUALITY_KEY = "pref_quality"
        private val PREF_QUALITY_ENTRIES = arrayOf("360", "720", "1080", "2160")

        private const val PREF_USE_MAX_QUALITY_KEY = "pref_use_max_quality"
        private const val PREF_USE_MAX_QUALITY_DEFAULT = true

        private const val PREF_SERVER_KEY = "pref_server"
        private val PREF_SERVER_ENTRIES = arrayOf("Основной", "Резервный 1", "Резервный 2")

        private const val PREF_DUB_TEAM_KEY = "prev_dub_team"

        private const val PREF_IGNORE_SUBS_KEY = "pref_ignore_subs"
        private const val PREF_IGNORE_SUBS_DEFAULT = true

        private const val PREF_USE_KODIK_KEY = "pref_use_kodik"
        private const val PREF_USE_KODIK_DEFAULT = true

        private const val PREF_AUTH_TOKEN_KEY = "pref_auth_token"
        private const val PREF_AUTH_EPOCH_KEY = "pref_auth_token_epoch"
        private const val PREF_AUTH_STATE_KEY = "pref_auth_token_state"
        private const val PREF_AUTH_STATE_TIME_KEY = "pref_auth_token_state_time"
        private const val PREF_AUTH_STATE_FP_KEY = "pref_auth_token_state_fp"

        private const val STATE_NEUTRAL = "neutral"
        private const val STATE_CONFIRMED = "confirmed"
        private const val STATE_REJECTED = "rejected"
        private const val STATE_BLOCKED = "blocked"

        private const val TOKEN_SUMMARY_MISSING = "Вставьте Bearer-токен аккаунта animelib.org для доступа к дорожкам Animelib"
        private const val TOKEN_SUMMARY_NEUTRAL = "Токен сохранён. Доступ пока не подтверждён"

        private const val PLAYER_ANIMELIB = "Animelib"
        private const val API_HOST = "hapi.hentaicdn.org"
        private const val SUBTITLE_HOST = "api.cdnlibs.org"
        private const val DEFAULT_VIDEO_SERVER = "https://video1.cdnlibs.org"

        // /.%D0%B0s = bytes 2E D0 B0 73: "." + U+0430 CYRILLIC SMALL LETTER A + "s".
        // Keep the percent-encoded form: a visual "a" (0x61) is a different path and 404s.
        internal const val VIDEO_PATH_ZONE = "/.%D0%B0s"

        private const val MAX_ERROR_BODY_BYTES = 8 * 1024L

        private val ATOB_REGEX = Regex("atob\\([^\"]")
    }

    override fun OkHttpClient.Builder.configureClient(): OkHttpClient.Builder = addInterceptor(::requestInterceptor)

    private fun requestInterceptor(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val host = request.url.host
        val builder = request.newBuilder()

        // Referer/Origin for covers, API and cdnlibs media/subtitles.
        if (host in coverDomains || host in cdnDomains || host == API_HOST) {
            builder.header("Referer", "https://$domain/")
            builder.header("Origin", "https://$domain")
        }
        if (host == API_HOST) {
            builder.header("Accept", "application/json, text/plain, */*")
            builder.header("X-Requested-With", "XMLHttpRequest")

            // A request that already took its snapshot before dispatch carries it as a tag and
            // must use that token. Only requests without a snapshot read the current one here.
            // Only the API host gets the token; cdnlibs and cover hosts never see it.
            if (request.url.isHttps) {
                val snapshot = request.tag(TokenSnapshot::class.java) ?: tokenSnapshot()
                val token = snapshot.token
                if (token.isNotBlank()) {
                    val authorization = if (token.startsWith("Bearer", ignoreCase = true)) token else "Bearer $token"
                    builder.header("Authorization", authorization)
                }
            }
        }

        val response = chain.proceed(builder.build())

        // Log 403 responses for easier debugging
        if (response.code == 403) {
            android.util.Log.w("Animelib", "HTTP 403 for ${request.url} (host=$host)")
        }

        return response
    }

    // =============================== Preference ===============================
    private val preferences by getPreferencesLazy()

    private fun currentToken(): String = preferences.getString(PREF_AUTH_TOKEN_KEY, "").orEmpty().trim()

    private fun currentEpoch(): Long = preferences.getLong(PREF_AUTH_EPOCH_KEY, 0L)

    private fun tokenSnapshot(): TokenSnapshot = synchronized(tokenEpochLock) {
        TokenSnapshot(currentToken(), currentEpoch())
    }

    private fun tokenFingerprint(token: String): String = MessageDigest.getInstance("SHA-256")
        .digest(token.toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(Locale.ROOT, it.toInt() and 0xFF) }

    private fun formatObservationTime(timestamp: Long): String = SimpleDateFormat("dd.MM HH:mm", Locale.ROOT).format(Date(timestamp))

    private fun tokenSummary(token: String = currentToken()): String {
        if (token.isEmpty()) return TOKEN_SUMMARY_MISSING
        if (preferences.getString(PREF_AUTH_STATE_FP_KEY, null) != tokenFingerprint(token)) {
            return TOKEN_SUMMARY_NEUTRAL
        }
        val timestamp = preferences.getLong(PREF_AUTH_STATE_TIME_KEY, 0L)
        if (timestamp <= 0L) return TOKEN_SUMMARY_NEUTRAL
        val time = formatObservationTime(timestamp)
        return when (preferences.getString(PREF_AUTH_STATE_KEY, null)) {
            STATE_CONFIRMED -> "$time — с этим токеном были доступны дорожки Animelib"
            STATE_REJECTED -> "$time — Animelib отклонил токен. Обновите токен"
            STATE_BLOCKED -> "$time — защита сайта заблокировала запрос к Animelib. Повторите позже"
            else -> TOKEN_SUMMARY_NEUTRAL
        }
    }

    private fun resetTokenObservation(token: String) {
        synchronized(tokenEpochLock) {
            val editor = preferences.edit()
            editor.putLong(PREF_AUTH_EPOCH_KEY, currentEpoch() + 1)
            if (token.isEmpty()) {
                editor.remove(PREF_AUTH_STATE_KEY)
                    .remove(PREF_AUTH_STATE_TIME_KEY)
                    .remove(PREF_AUTH_STATE_FP_KEY)
            } else {
                editor.putString(PREF_AUTH_STATE_KEY, STATE_NEUTRAL)
                    .putLong(PREF_AUTH_STATE_TIME_KEY, 0L)
                    .putString(PREF_AUTH_STATE_FP_KEY, tokenFingerprint(token))
            }
            editor.apply()
        }
    }

    private fun recordTokenObservation(state: String, snapshot: TokenSnapshot) {
        if (snapshot.epoch != currentEpoch()) return
        if (snapshot.token.isEmpty()) return
        synchronized(tokenEpochLock) {
            if (snapshot.epoch != currentEpoch()) return
            preferences.edit()
                .putString(PREF_AUTH_STATE_KEY, state)
                .putLong(PREF_AUTH_STATE_TIME_KEY, System.currentTimeMillis())
                .putString(PREF_AUTH_STATE_FP_KEY, tokenFingerprint(snapshot.token))
                .apply()
        }
        tokenPreference?.let { pref ->
            Handler(Looper.getMainLooper()).post {
                // The summary setter raises notifyChanged() itself; calling it directly is
                // not allowed (protected in androidx.preference.Preference).
                pref.summary = tokenSummary()
            }
        }
    }

    private fun observeEpisodeResponse(players: List<VideoInfo>?, snapshot: TokenSnapshot) {
        if (snapshot.epoch != currentEpoch()) return
        if (snapshot.token.isEmpty()) return
        // Only the Animelib track proves access; its absence, filters and empty results do not.
        if (players?.any { it.player.equals(PLAYER_ANIMELIB, ignoreCase = true) } == true) {
            recordTokenObservation(STATE_CONFIRMED, snapshot)
        }
    }

    private fun observeEpisodeFailure(code: Int, contentType: String?, body: String, snapshot: TokenSnapshot) {
        if (snapshot.epoch != currentEpoch()) return
        if (snapshot.token.isEmpty()) return
        val trimmedBody = body.trimStart()
        val isJson = contentType?.contains("json", ignoreCase = true) == true || trimmedBody.startsWith("{")
        val isHtml = contentType?.contains("html", ignoreCase = true) == true || trimmedBody.startsWith("<")
        when {
            // 401 JSON proves rejection; 403 HTML is a transport block and says nothing about the token.
            code == 401 && isJson -> recordTokenObservation(STATE_REJECTED, snapshot)
            code == 403 && isHtml -> recordTokenObservation(STATE_BLOCKED, snapshot)
            // 404 JSON and other failures say nothing about the token.
        }
    }

    private fun entriesCountLabel(count: Int): String = when {
        count % 100 in 11..14 -> "$count записей"
        count % 10 == 1 -> "$count запись"
        count % 10 in 2..4 -> "$count записи"
        else -> "$count записей"
    }

    private fun studioSummary(value: String?): String {
        val studios = value.orEmpty().trim()
        return if (studios.isEmpty()) {
            "Студии не выбраны. Показываются все студии"
        } else {
            "$studios — через запятую"
        }
    }

    private fun qualitySummary(selected: Set<String>?): String {
        val values = selected?.takeIf { it.isNotEmpty() } ?: PREF_QUALITY_ENTRIES.toSet()
        return values.sortedByDescending { it.toIntOrNull() ?: 0 }
            .joinToString(", ") { "${it}p" }
    }

    override fun setupPreferenceScreen(screen: PreferenceScreen) {
        PreferenceCategory(screen.context).apply {
            title = "01 Доступ · 1 запись"
        }.also(screen::addPreference)

        EditTextPreference(screen.context).apply {
            key = PREF_AUTH_TOKEN_KEY
            title = "Токен доступа"
            summary = tokenSummary()
            setDefaultValue("")
            setOnBindEditTextListener { editText ->
                editText.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            }
            setOnPreferenceChangeListener { pref, newValue ->
                val token = (newValue as? String).orEmpty().trim()
                resetTokenObservation(token)
                (pref as? EditTextPreference)?.summary = tokenSummary(token)
                true
            }
            tokenPreference = this
        }.also(screen::addPreference)

        val showQuality = !preferences.getBoolean(PREF_USE_MAX_QUALITY_KEY, PREF_USE_MAX_QUALITY_DEFAULT)
        val playbackCount = if (showQuality) 5 else 4
        PreferenceCategory(screen.context).apply {
            title = "02 Воспроизведение · ${entriesCountLabel(playbackCount)}"
        }.also(screen::addPreference)

        ListPreference(screen.context).apply {
            key = PREF_SERVER_KEY
            title = "Сервер плеера"
            entries = PREF_SERVER_ENTRIES
            entryValues = PREF_SERVER_ENTRIES
            summary = "%s"
            setDefaultValue(PREF_SERVER_ENTRIES[0])
        }.also(screen::addPreference)

        SwitchPreferenceCompat(screen.context).apply {
            key = PREF_USE_MAX_QUALITY_KEY
            title = "Использовать максимальное качество"
            summary = "Для каждой студии озвучки выбирается максимальное качество"
            setDefaultValue(PREF_USE_MAX_QUALITY_DEFAULT)

            setOnPreferenceChangeListener { _, newValue ->
                val value = newValue as Boolean

                val text = if (value) {
                    "Предпочитаемое качество пропадет после закрытия окна настроек"
                } else {
                    "Откройте настройки заново чтобы выбрать предпочитаемое качество"
                }
                Toast.makeText(screen.context, text, Toast.LENGTH_LONG).show()

                preferences.edit().putBoolean(key, value).commit()
            }
        }.also(screen::addPreference)

        if (showQuality) {
            MultiSelectListPreference(screen.context).apply {
                key = PREF_QUALITY_KEY
                title = "Предпочитаемое качество"
                entries = PREF_QUALITY_ENTRIES
                entryValues = PREF_QUALITY_ENTRIES
                setDefaultValue(PREF_QUALITY_ENTRIES.toSet())
                summary = qualitySummary(preferences.getStringSet(PREF_QUALITY_KEY, null))
                setOnPreferenceChangeListener { pref, newValue ->
                    val selected = (newValue as? Set<*>)?.filterIsInstance<String>()?.toSet()
                    (pref as? MultiSelectListPreference)?.summary = qualitySummary(selected)
                    true
                }
            }.also(screen::addPreference)
        }

        SwitchPreferenceCompat(screen.context).apply {
            key = PREF_USE_KODIK_KEY
            title = "Дорожки Kodik"
            summary = "Некоторые видео доступны только в Kodik, но он может работать нестабильно"
            setDefaultValue(PREF_USE_KODIK_DEFAULT)
        }.also(screen::addPreference)

        SwitchPreferenceCompat(screen.context).apply {
            key = PREF_IGNORE_SUBS_KEY
            title = "Игнорировать субтитры"
            summary = "Исключает видео с субтитрами"
            setDefaultValue(PREF_IGNORE_SUBS_DEFAULT)
        }.also(screen::addPreference)

        PreferenceCategory(screen.context).apply {
            title = "03 Студии · 1 запись"
        }.also(screen::addPreference)

        EditTextPreference(screen.context).apply {
            key = PREF_DUB_TEAM_KEY
            title = "Предпочитаемые студии озвучки"
            summary = studioSummary(preferences.getString(PREF_DUB_TEAM_KEY, ""))
            setDefaultValue("")
            setOnPreferenceChangeListener { pref, newValue ->
                (pref as? EditTextPreference)?.summary = studioSummary(newValue as? String)
                true
            }
        }.also(screen::addPreference)
    }

    // =============================== Details ===============================
    private fun detailsRequest(anime: SAnime): Request {
        val url = apiUrl.toHttpUrl().newBuilder()
        url.addPathSegment("anime")
        url.addPathSegment(anime.url)
        url.addQueryParameter("fields[]", "genres")
        url.addQueryParameter("fields[]", "summary")
        url.addQueryParameter("fields[]", "authors")
        url.addQueryParameter("fields[]", "publisher")
        url.addQueryParameter("fields[]", "otherNames")
        url.addQueryParameter("fields[]", "anime_status_id")

        return GET(url.build())
    }

    override fun getAnimeUrl(anime: SAnime) = "$baseUrl/${anime.url}"

    private fun detailsParse(response: Response) = response.parseAs<AnimeInfo>().data.toSAnime()

    // =============================== Related ===============================
    override val hasRelatedAnime = true

    private fun relatedRequest(anime: SAnime): Request {
        val url = apiUrl.toHttpUrl().newBuilder()
        url.addPathSegment("anime")
        url.addPathSegment(anime.url)
        url.addPathSegment("similar")

        return GET(url.build())
    }

    override suspend fun fetchRelatedAnime(anime: SAnime): List<Related> = listOf(Related("Similar", client.newCall(relatedRequest(anime)).awaitSuccess().use(::relatedParse)))

    private fun relatedParse(response: Response): List<SAnime> {
        val animeList = response.parseAs<AnimeSimilars>()

        return animeList.data.map { it.media.toSAnime() }
    }

    // =========================== Anime & Episode Updates ===========================

    override suspend fun fetchAnimeUpdate(
        anime: SAnime,
        episodes: List<SEpisode>,
        fetchDetails: Boolean,
        fetchEpisodes: Boolean,
    ): SAnimeUpdate {
        val updatedAnime = if (fetchDetails) {
            client.newCall(detailsRequest(anime)).awaitSuccess().use(::detailsParse).apply { url = anime.url }
        } else {
            anime
        }
        val updatedEpisodes = if (fetchEpisodes) {
            client.newCall(episodeRequest(anime)).awaitSuccess().use(::episodesParse)
        } else {
            episodes
        }
        return SAnimeUpdate(updatedAnime, updatedEpisodes)
    }

    // =============================== Episodes ===============================
    // The API expects the numeric anime id; SAnime.url stays the slug key for /api/anime/{slug}.
    private fun resolveAnimeId(anime: SAnime): String = animeIds[anime.url]?.toString()
        ?: anime.url.substringAfterLast('/').substringBefore("--").toIntOrNull()?.toString()
        ?: anime.url

    private fun episodeRequest(anime: SAnime): Request {
        val url = apiUrl.toHttpUrl().newBuilder()
        url.addPathSegment("episodes")
        url.addQueryParameter("anime_id", resolveAnimeId(anime))

        return GET(url.build())
    }

    private fun episodesParse(response: Response): List<SEpisode> {
        val episodeList = response.parseAs<EpisodeList>()

        return episodeList.data.map { it.toSEpisode() }.reversed()
    }

    // =============================== Video List ===============================
    override suspend fun fetchVideoList(hoster: Hoster): List<Video> = hoster.videoList ?: emptyList()

    override suspend fun fetchHosterList(episode: SEpisode): List<Hoster> {
        val snapshot = tokenSnapshot()
        return client.newCall(videoRequest(episode, snapshot)).await().use { response ->
            if (!response.isSuccessful) {
                val body = response.peekBody(MAX_ERROR_BODY_BYTES).string()
                observeEpisodeFailure(response.code, response.header("Content-Type"), body, snapshot)
                throw HttpException(response.code)
            }
            val episodeData = response.parseAs<EpisodeVideoData>()
            observeEpisodeResponse(episodeData.data.players, snapshot)
            videoParse(episodeData).toHosterList()
        }
    }

    private suspend fun videoParse(episodeData: EpisodeVideoData): List<Video> {
        val hasAnimelib = episodeData.data.players?.any { it.player.equals(PLAYER_ANIMELIB, ignoreCase = true) } == true
        // /api/constants is optional: Kodik-only responses never call it and a failure falls back.
        val videoServer = if (hasAnimelib) fetchPreferredVideoServer() else DEFAULT_VIDEO_SERVER
        val teams = preferences.getString(PREF_DUB_TEAM_KEY, "").orEmpty()
            .split(',')
            .map { it.trim() }
            .filter { it.isNotEmpty() }

        val preferredTeams = episodeData.data.players?.filter { videoInfo ->
            teams.isEmpty() || teams.any { videoInfo.team.name.contains(it, true) }
        } ?: episodeData.data.players

        val useMaxQuality = preferences.getBoolean(
            PREF_USE_MAX_QUALITY_KEY,
            PREF_USE_MAX_QUALITY_DEFAULT,
        )
        val videoInfoList = preferredTeams?.filter { videoInfo ->
            val quality = bestQuality(videoInfo)
            val noneBetter = preferredTeams.none {
                bestQuality(it) > quality && it.team.name == videoInfo.team.name
            }

            noneBetter || !useMaxQuality
        } ?: preferredTeams

        val ignoreSubs = preferences.getBoolean(PREF_IGNORE_SUBS_KEY, PREF_IGNORE_SUBS_DEFAULT)

        return videoInfoList?.parallelCatchingFlatMap { videoInfo ->
            if (ignoreSubs && videoInfo.translationInfo.id == 1) {
                return@parallelCatchingFlatMap emptyList()
            }
            val playerName = videoInfo.player.lowercase()
            when (playerName) {
                "kodik" -> kodikVideoLinks(videoInfo.src, videoInfo.team.name)
                "animelib" -> animelibVideoLinks(videoInfo, videoServer)
                else -> emptyList()
            }
        } ?: emptyList()
    }

    private fun videoRequest(episode: SEpisode, snapshot: TokenSnapshot): Request {
        val path = if (episode.url.startsWith("http")) {
            episode.url.toHttpUrl().encodedPath
        } else {
            episode.url
        }
        return GET(
            apiSite.toHttpUrl().newBuilder()
                .addPathSegments(path.removePrefix("/"))
                .build(),
        ).newBuilder()
            .tag(TokenSnapshot::class.java, snapshot)
            .build()
    }

    // =============================== Latest ===============================
    private fun latestParse(response: Response) = popularParse(response)

    override suspend fun getLatestUpdates(page: Int): AnimesPage = client.newCall(latestRequest(page)).awaitSuccess().use(::latestParse)

    private fun latestRequest(page: Int): Request {
        val url = apiUrl.toHttpUrl().newBuilder()
        url.addPathSegment("anime")
        url.addQueryParameter("page", page.toString())
        url.addQueryParameter("site_id[]", "5")
        url.addQueryParameter("links[]", "")
        url.addQueryParameter("sort_by", "last_episode_at")

        return GET(url.build())
    }

    // =============================== Popular ===============================
    private fun popularParse(response: Response): AnimesPage {
        val animeList = response.parseAs<AnimeList>()

        val hasNext = !animeList.links?.next.isNullOrEmpty()
        val animes = animeList.data.map { it.toSAnime() }
        return AnimesPage(animes, hasNext)
    }

    override suspend fun getPopularAnime(page: Int): AnimesPage = client.newCall(popularRequest(page)).awaitSuccess().use(::popularParse)

    private fun popularRequest(page: Int): Request {
        val url = apiUrl.toHttpUrl().newBuilder()
        url.addPathSegment("anime")
        url.addQueryParameter("page", page.toString())
        url.addQueryParameter("site_id[]", "5")
        url.addQueryParameter("links[]", "")

        return GET(url.build())
    }

    // =============================== Search ===============================
    private fun searchParse(response: Response) = popularParse(response)

    override suspend fun getSearchAnime(page: Int, query: String, filters: AnimeFilterList): AnimesPage = client.newCall(searchRequest(page, query, filters)).awaitSuccess().use(::searchParse)

    private fun searchRequest(page: Int, query: String, filters: AnimeFilterList): Request {
        val searchParams = AnimelibFilters.getSearchParameters(filters)

        val url = apiUrl.toHttpUrl().newBuilder()
        url.addPathSegment("anime")
        url.addQueryParameter("page", page.toString())
        url.addQueryParameter("site_id[]", "5")
        url.addQueryParameter("links[]", "")

        searchParams.genres.include.forEach { url.addQueryParameter("genres[]", it) }
        searchParams.genres.exclude.forEach { url.addQueryParameter("genres_exclude[]", it) }
        searchParams.format.forEach { url.addQueryParameter("types[]", it) }
        searchParams.pegi.forEach { url.addQueryParameter("caution[]", it) }
        searchParams.ongoingStatus.forEach { url.addQueryParameter("status[]", it) }

        url.addQueryParameter("sort_by", searchParams.sortOrder)
        if (searchParams.sortDirection.isNotEmpty()) {
            url.addQueryParameter("sort_type", searchParams.sortDirection)
        }

        url.addQueryParameter("q", query)

        return GET(url.build())
    }

    override fun getFilterList() = AnimelibFilters.FILTER_LIST

    // =============================== Utils ===============================
    private suspend fun fetchPreferredVideoServer(): String = runCatching {
        val url = apiUrl.toHttpUrl().newBuilder()
        url.addPathSegment("constants")
        url.addQueryParameter("fields[]", "videoServers")

        val videoServers = client.newCall(GET(url.build())).awaitSuccess()
            .use { it.parseAs<VideoServerData>() }
        val servers = videoServers.data.videoServers

        val serverPreference = preferences.getString(PREF_SERVER_KEY, PREF_SERVER_ENTRIES[0])
        val chosen = if (serverPreference.isNullOrEmpty()) {
            servers[0].url
        } else {
            servers.firstOrNull { it.label == serverPreference }?.url ?: servers[0].url
        }

        if (servers.none { it.label == serverPreference }) {
            val labels = servers.joinToString { it.label }
            android.util.Log.w("Animelib", "Video server preference '$serverPreference' not among $labels")
        }
        chosen
    }.getOrElse { e ->
        if (e is CancellationException) throw e
        android.util.Log.w("Animelib", "fetchPreferredVideoServer failed, using $DEFAULT_VIDEO_SERVER", e)
        DEFAULT_VIDEO_SERVER
    }

    private suspend fun kodikVideoLinks(playerUrl: String?, teamName: String): List<Video> {
        val useKodik = preferences.getBoolean(PREF_USE_KODIK_KEY, PREF_USE_KODIK_DEFAULT)
        if (playerUrl.isNullOrEmpty() || !useKodik) {
            return emptyList()
        }

        val kodikPage = UrlUtils.fixUrl(playerUrl) ?: return emptyList()
        val headers = Headers.Builder()
        headers.add("Referer", "$baseUrl/")

        // Parse form parameters for video link request
        val page = client.newCall(GET(kodikPage, headers.build())).awaitSuccess().useAsJsoup()
        val urlParams = page.selectFirst("script:containsData($domain)")?.data()
            ?: return emptyList()

        val formData = urlParams.substringAfter("urlParams = '")
            .substringBefore("'")
            .parseAs<KodikForm>()

        if (formData.dSign.isEmpty()) {
            return emptyList()
        }

        val kodikDomain = formData.pd
        val formBody = FormBody.Builder()
        formBody.add("d", formData.d)
        formBody.add("d_sign", Uri.decode(formData.dSign))
        formBody.add("pd", formData.pd)
        formBody.add("pd_sign", Uri.decode(formData.pdSign))
        formBody.add("ref", Uri.decode(formData.ref))
        formBody.add("ref_sign", Uri.decode(formData.refSign))

        val urlParts = playerUrl.split('/')
        formBody.add("type", urlParts[3])
        formBody.add("id", urlParts[4])
        formBody.add("hash", urlParts[5])

        val videoInfoRequest = Request.Builder()
            .url("https://$kodikDomain/ftor")
            .post(formBody.build())
            .headers(
                Headers.Builder().apply {
                    set("Referer", "$baseUrl/")
                    set("Origin", "https://$domain")
                    set("User-Agent", "Mozilla/5.0 (Android)")
                }.build(),
            )
            .build()

        val kodikData = client.newCall(videoInfoRequest).awaitSuccess().parseAs<KodikData>()

        // Load js with encode algorithm and parse it
        val scriptUrl = page.selectFirst("script[src*=player_single]")?.attr("abs:src")
            ?: return emptyList()
        val jsScript = client.newCall(GET(scriptUrl)).awaitSuccess().bodyString()
        val atob = ATOB_REGEX.find(jsScript) ?: return emptyList()

        var encodeScript = ""
        val deque = ArrayDeque<Char>()
        deque.addFirst('(')
        for (i in atob.range.last until jsScript.length) {
            val char = jsScript[i]
            if (char in arrayOf('(', '{')) {
                deque.addFirst(char)
            } else if (char in arrayOf(')', '}')) {
                if (deque.isNotEmpty()) {
                    deque.removeFirst()
                }
            }

            if (deque.isNotEmpty()) {
                encodeScript += char
            } else {
                break
            }
        }

        val useMaxQuality = preferences.getBoolean(
            PREF_USE_MAX_QUALITY_KEY,
            PREF_USE_MAX_QUALITY_DEFAULT,
        )
        val qualityPreference = preferences.getStringSet(PREF_QUALITY_KEY, emptySet())
        val qualityList = if (useMaxQuality) {
            listOf("720")
        } else if (!qualityPreference.isNullOrEmpty()) {
            qualityPreference.toList()
        } else {
            listOf("360", "480", "720")
        }

        val videoList = qualityList.flatMap { quality ->
            val quickJs = QuickJs.create()
            val videoInfo = when (quality) {
                "360" -> kodikData.links.ugly[0].src
                "480" -> kodikData.links.bad[0].src
                "720" -> kodikData.links.good[0].src
                else -> return@flatMap emptyList()
            }

            val base64Url = quickJs.use {
                it.evaluate("t='$videoInfo'; $encodeScript")
            }.toString()

            val hlsUrl = Base64.decode(base64Url, Base64.DEFAULT).toString(Charsets.UTF_8)
            val playlistUrl = UrlUtils.fixUrl(hlsUrl) ?: return@flatMap emptyList()

            playlistUtils.extractFromHls(
                playlistUrl,

                videoNameGen = { "$teamName (${quality}p Kodik)" },
            )
        }

        return videoList
    }

    private fun animelibVideoLinks(videoInfo: VideoInfo, serverUrl: String): List<Video> {
        if (videoInfo.video == null) {
            return emptyList()
        }

        val subtitles = videoInfo.subtitles?.map {
            val url = it.src
            val lang = "${videoInfo.team.name} (${it.format})"
            Track(url, lang)
        } ?: emptyList()

        val useMaxQuality = preferences.getBoolean(
            PREF_USE_MAX_QUALITY_KEY,
            PREF_USE_MAX_QUALITY_DEFAULT,
        )
        val maxQuality = bestQuality(videoInfo)
        val qualityPreference = preferences.getStringSet(PREF_QUALITY_KEY, emptySet())
        val videoHeaders = Headers.headersOf("Referer", "$baseUrl/")
        val translationLabel = videoInfo.translationInfo.label?.takeIf { it.isNotBlank() }
        val resolvedServer = normalizeAnimelibVideoServer(serverUrl) ?: DEFAULT_VIDEO_SERVER.also {
            android.util.Log.w("Animelib", "Invalid video server '$serverUrl', falling back to $DEFAULT_VIDEO_SERVER")
        }

        val videoList = videoInfo.video.quality.mapNotNull {
            if (useMaxQuality && it.quality != maxQuality) {
                return@mapNotNull null
            } else if (!useMaxQuality && !qualityPreference.isNullOrEmpty()) {
                if (!qualityPreference.contains(it.quality.toString())) {
                    return@mapNotNull null
                }
            }

            // Build absolute URL for the video; `href` may be absolute or relative
            val href = it.href.trim()
            val url = buildAnimelibVideoUrl(resolvedServer, href) ?: return@mapNotNull null

            val quality = if (translationLabel != null) {
                "${videoInfo.team.name} ($translationLabel, ${it.quality}p Animelib)"
            } else {
                "${videoInfo.team.name} (${it.quality}p Animelib)"
            }

            Video(
                videoUrl = url,
                videoTitle = quality,
                resolution = it.quality,
                bitrate = it.bitrate,
                headers = videoHeaders,
                subtitleTracks = subtitles,
            )
        }

        return videoList
    }

    private fun bestQuality(videoInfo: VideoInfo): Int = when (videoInfo.player.lowercase()) {
        "animelib" -> videoInfo.video?.quality?.maxBy { it.quality }?.quality ?: 0
        "kodik" -> 720
        else -> 0
    }

    // =============================== Converters ===============================
    @OptIn(AnimiruOnly::class)
    private fun convertStatus(status: Int): Int = when (status) {
        1 -> SAnime.ONGOING

        2 -> SAnime.COMPLETED

        3 -> SAnime.UPCOMING

        4 -> SAnime.ON_HIATUS

        5 -> SAnime.CANCELLED

        else -> {
            SAnime.UNKNOWN
        }
    }

    // Extract plain text from summary which can be either a string or a structured JSON doc
    private fun extractTextFromSummary(element: JsonElement?): String? {
        if (element == null) return null

        val sb = StringBuilder()

        fun recurse(el: JsonElement) {
            when (el) {
                is JsonPrimitive -> {
                    // Append primitive content (string, number, etc.)
                    sb.append(el.content)
                }
                is JsonObject -> {
                    // If node has a 'text' field, append it
                    el["text"]?.let { textEl ->
                        if (textEl is JsonPrimitive) sb.append(textEl.content)
                    }
                    // Recurse into 'content' arrays or other fields that may contain text
                    el["content"]?.let { recurse(it) }
                }
                is JsonArray -> {
                    for (child in el) {
                        recurse(child)
                        // Separate block nodes with a space
                        sb.append(" ")
                    }
                }
            }
        }

        recurse(element)

        val result = sb.toString().replace(spaceRegex, " ").trim()
        return result.ifEmpty { null }
    }

    private val spaceRegex by lazy { Regex("\\s+") }

    // Normalize cover URL which can be absolute, protocol-relative, or relative path
    private fun normalizeCoverUrl(url: String?): String? {
        if (url.isNullOrBlank()) return null
        val trimmed = url.trim()

        return UrlUtils.fixUrl(trimmed, "https://$defaultCoverDomain")
    }

    private fun AnimeData.toSAnime() = SAnime.create().apply {
        setUrlWithoutDomain(href)
        animeIds[url] = id
        title = rusName ?: engName ?: run {
            when (otherNames) {
                is JsonArray -> otherNames.firstOrNull()?.let { if (it is JsonPrimitive) it.content else null }
                is JsonPrimitive -> otherNames.content
                else -> null
            }
        } ?: href
        thumbnail_url = normalizeCoverUrl(cover.default)
        description = extractTextFromSummary(summary)
        status = convertStatus(animeStatus.id)
        genre = genres?.joinToString { it.name }
        author = publisher?.joinToString { it.name }
        artist = authors?.joinToString { it.name }
    }

    private fun EpisodeInfo.toSEpisode() = SEpisode.create().apply {
        setUrlWithoutDomain("api/episodes/$id")
        name = "Сезон $season Серия $number $episodeName"
        episode_number = number.toFloatOrNull() ?: 0f
        date_upload = dateTimeFormatter.tryParse(date)
    }
}

private const val VIDEO1_HOST = "video1.cdnlibs.org"

// Pure normalization (no Android runtime): accept absolute URLs, protocol-relative "//host"
// and bare hosts. Returns null when the result is not a parseable http(s) URL with a host.
internal fun normalizeAnimelibVideoServer(serverUrl: String): String? {
    val trimmed = serverUrl.trim()
    if (trimmed.isEmpty()) return null
    val fixed = UrlUtils.fixUrl(trimmed) ?: return null
    val withScheme = when {
        fixed.startsWith("http://", ignoreCase = true) ||
            fixed.startsWith("https://", ignoreCase = true) -> fixed
        "://" in fixed -> return null
        else -> "https://$fixed"
    }
    val parsed = withScheme.toHttpUrlOrNull() ?: return null
    if (parsed.host.isBlank()) return null
    return parsed.toString().trimEnd('/')
}

// Pure URL builder: the /.%D0%B0s zone is a path rule of the final URL's host, verified live —
// video1.cdnlibs.org needs it (206 with Range; 404 without) and api.cdnlibs.org plus other hosts
// serve href literally (200 with Range ignored).
internal fun buildAnimelibVideoUrl(serverUrl: String, href: String): String? {
    val server = normalizeAnimelibVideoServer(serverUrl) ?: return null
    val bareUrl = UrlUtils.fixUrl(href, server) ?: return null
    val host = bareUrl.toHttpUrlOrNull()?.host ?: return null
    val relativePath = href.startsWith("/") && !href.startsWith("//")
    return if (host == VIDEO1_HOST && relativePath) {
        // Verified form is /.%D0%B0s//uploads/… (double slash): the zone literal carries no
        // trailing slash while href starts with "/", so the separator is added explicitly.
        // With a single slash the CDN returns 404.
        UrlUtils.fixUrl(Animelib.VIDEO_PATH_ZONE + "/" + href, server)
    } else {
        bareUrl
    }
}
