package com.dklabs.deepseeklite;

import org.junit.Test;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import static org.junit.Assert.*;

public class AndroidCoreHelpersTest {

    @Test public void sanitizeFileNameStripsTraversalAndIllegalChars() {
        assertEquals("report.pdf", FileBridgeHelper.sanitizeFileName("../../etc/report.pdf", "export.bin"));
        assertEquals("photo.png", FileBridgeHelper.sanitizeFileName("C:\\Users\\test\\photo.png", "export.bin"));
        assertEquals("a_b_c_.md", FileBridgeHelper.sanitizeFileName("a:b*c?.md", "export.bin"));
        assertEquals("export.bin", FileBridgeHelper.sanitizeFileName("...", "export.bin"));
        assertEquals("export.bin", FileBridgeHelper.sanitizeFileName("   ", "export.bin"));
        assertEquals("export.bin", FileBridgeHelper.sanitizeFileName(null, "export.bin"));
        String longName = "a".repeat(140) + ".pdf";
        String trimmed = FileBridgeHelper.sanitizeFileName(longName, "export.bin");
        assertTrue(trimmed.length() <= 100);
        assertTrue(trimmed.endsWith(".pdf"));
    }

    @Test public void resolveImageMimeAndExtensionHandlesFallbacks() {
        assertEquals("image/jpeg", FileBridgeHelper.resolveImageMime("image/jpeg; charset=binary", "x"));
        assertEquals("image/webp", FileBridgeHelper.resolveImageMime("application/octet-stream", "pic.WEBP"));
        assertEquals("image/png", FileBridgeHelper.resolveImageMime("", "noext"));
        assertEquals("photo.png", FileBridgeHelper.ensureExtension("photo", "image/png"));
        assertEquals("photo.jpg", FileBridgeHelper.ensureExtension("photo", "image/jpeg"));
        assertEquals("photo.webp", FileBridgeHelper.ensureExtension("photo.webp", "image/png"));
    }

    @Test public void sanitizeNotificationTextCollapsesWhitespaceAndTruncates() {
        assertEquals("Quovia", ChatKeepAliveService.sanitizeNotificationText(" \n\t ", "Quovia", 60));
        assertEquals("hello world", ChatKeepAliveService.sanitizeNotificationText("hello\n\tworld", "Quovia", 60));
        String truncated = ChatKeepAliveService.sanitizeNotificationText("abcdefghij", "Quovia", 5);
        assertEquals(5, truncated.length());
        assertTrue(truncated.endsWith("…"));
    }

    @Test public void audioRmsLevelIsNormalizedAndRoundedToThreeDecimals() {
        assertEquals(0.0, NativeAudioRecorder.computeBufferLevel(new byte[1920], 1920), 0.0001);
        assertEquals(0.0, NativeAudioRecorder.computeBufferLevel(null, 0), 0.0001);

        // Full-scale PCM should saturate cleanly to 1.0
        ByteBuffer full = ByteBuffer.allocate(320).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < 160; i++) full.putShort((short) (i % 2 == 0 ? 32767 : -32768));
        assertEquals(1.0, NativeAudioRecorder.computeBufferLevel(full.array(), full.array().length), 0.0001);

        // Moderate speech amplitude (~5243 -> norm ~0.16 -> scaled ~0.4)
        ByteBuffer mid = ByteBuffer.allocate(320).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < 160; i++) mid.putShort((short) (i % 2 == 0 ? 5243 : -5243));
        double level = NativeAudioRecorder.computeBufferLevel(mid.array(), mid.array().length);
        assertTrue("Expected moderate level in (0.3, 0.5), got " + level, level > 0.3 && level < 0.5);
        assertEquals(level, Math.round(level * 1000.0) / 1000.0, 1e-9);
    }
}
