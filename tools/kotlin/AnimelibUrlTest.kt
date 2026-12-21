package eu.kanade.tachiyomi.animeextension.ru.animelib

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Level-2 (future JUnit artifact) for ANIMELIB.md §10.5 / spec criterion #5.
 *
 * Calls the real pure helpers `normalizeAnimelibVideoServer` / `buildAnimelibVideoUrl`
 * (which in turn call the real `UrlUtils.fixUrl`). No network, no sleep.
 *
 * This file is NOT executed today: extension modules have no test source set or
 * test dependencies configured (AGENTS.md:27-29; build-logic ExtensionPlugin.kt:58-70, 211-217).
 * The offline executable guard is `tools/url_guard.mjs` (Deno runner).
 */
class AnimelibUrlTest {

    private val referenceHref =
        "/uploads/converted_videos/anime/26682/players/185016/ac58bf01-de97-4ed8-8f74-a77334cbbe8c_360.mp4"

    private val video1Base = "https://video1.cdnlibs.org"
    private val apiBase = "https://api.cdnlibs.org"
    private val otherBase = "https://other.example.org"

    @Test
    fun `VIDEO_PATH_ZONE is percent-encoded Cyrillic U+0430 not Latin a`() {
        val zone = Animelib.VIDEO_PATH_ZONE
        assertEquals("/.%D0%B0s", zone)
        assertFalse(
            "ANIMELIB.md §2.1 trap: Latin a (0x61) instead of Cyrillic U+0430 (D0 B0)",
            zone.contains("/.as"),
        )
        assertArrayEquals(
            byteArrayOf(0x2F, 0x2E, 0x25, 0x44, 0x30, 0x25, 0x42, 0x30, 0x73),
            zone.toByteArray(Charsets.US_ASCII),
        )
        assertArrayEquals(
            byteArrayOf(0x2F, 0x2E, 0xD0.toByte(), 0xB0.toByte(), 0x73),
            percentDecode(zone),
        )
    }

    @Test
    fun `B1 video1 URL with zone prefix keeps double slash byte-exact`() {
        // ANIMELIB.md §7.3 [П]: video1 + /.%D0%B0s + "/" separator + href -> .../.%D0%B0s//uploads/...
        // Production builds this as UrlUtils.fixUrl(Animelib.VIDEO_PATH_ZONE + "/" + href, server)
        // (Animelib.kt:936-938); expected stays byte-exact from the verified curl→206 form.
        val expected =
            "https://video1.cdnlibs.org/.%D0%B0s//uploads/converted_videos/anime/26682/players/185016/ac58bf01-de97-4ed8-8f74-a77334cbbe8c_360.mp4"
        val actual = buildAnimelibVideoUrl(video1Base, referenceHref)

        assertEquals(expected, actual)
        assertArrayEquals(expected.toByteArray(Charsets.UTF_8), actual!!.toByteArray(Charsets.UTF_8))
        assertTrue("double slash artifact must be preserved", actual.contains("/.%D0%B0s//uploads/"))
        assertFalse(
            "result must not contain raw Cyrillic U+0430 bytes",
            actual.toByteArray(Charsets.UTF_8).any { it == 0xD0.toByte() },
        )
    }

    @Test
    fun `B2 api host gets bare href without zone prefix`() {
        val expected =
            "https://api.cdnlibs.org/uploads/converted_videos/anime/26682/players/185016/ac58bf01-de97-4ed8-8f74-a77334cbbe8c_360.mp4"
        val actual = buildAnimelibVideoUrl(apiBase, referenceHref)
        assertEquals(expected, actual)
        assertFalse(actual!!.contains(Animelib.VIDEO_PATH_ZONE))
    }

    @Test
    fun `B3 other host gets bare href without zone prefix`() {
        val expected =
            "https://other.example.org/uploads/converted_videos/anime/26682/players/185016/ac58bf01-de97-4ed8-8f74-a77334cbbe8c_360.mp4"
        val actual = buildAnimelibVideoUrl(otherBase, referenceHref)
        assertEquals(expected, actual)
        assertFalse(actual!!.contains(Animelib.VIDEO_PATH_ZONE))
    }

    @Test
    fun `B4 server normalization accepts bare and protocol-relative hosts and rejects garbage`() {
        assertEquals(video1Base, normalizeAnimelibVideoServer("video1.cdnlibs.org"))
        assertEquals(video1Base, normalizeAnimelibVideoServer("//video1.cdnlibs.org"))
        assertNull(normalizeAnimelibVideoServer("::::"))
        assertNull(normalizeAnimelibVideoServer(""))
        assertNull(normalizeAnimelibVideoServer("   "))

        val expected =
            "https://video1.cdnlibs.org/.%D0%B0s//uploads/converted_videos/anime/26682/players/185016/ac58bf01-de97-4ed8-8f74-a77334cbbe8c_360.mp4"
        assertEquals(expected, buildAnimelibVideoUrl("video1.cdnlibs.org", referenceHref))
        assertEquals(expected, buildAnimelibVideoUrl("//video1.cdnlibs.org", referenceHref))
        assertNull(buildAnimelibVideoUrl("::::", referenceHref))
    }

    @Test
    fun `B5 protocol-relative uploads href without zone resolves to https uploads host`() {
        // Documented negative case: relativePath is false for "//uploads/...", so no zone.
        val protocolRelative = "//" + referenceHref.removePrefix("/")
        val expected =
            "https://uploads/converted_videos/anime/26682/players/185016/ac58bf01-de97-4ed8-8f74-a77334cbbe8c_360.mp4"
        val actual = buildAnimelibVideoUrl(video1Base, protocolRelative)
        assertEquals(expected, actual)
        assertFalse(actual!!.contains("video1.cdnlibs.org"))
        assertFalse(actual.contains(Animelib.VIDEO_PATH_ZONE))
    }

    private fun percentDecode(input: String): ByteArray {
        val out = ArrayList<Byte>()
        var i = 0
        while (i < input.length) {
            if (input[i] == '%') {
                out.add(input.substring(i + 1, i + 3).toInt(16).toByte())
                i += 3
            } else {
                out.add(input[i].code.toByte())
                i++
            }
        }
        return out.toByteArray()
    }
}
