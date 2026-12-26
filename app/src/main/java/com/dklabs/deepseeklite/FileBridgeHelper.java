package com.dklabs.deepseeklite;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.HapticFeedbackConstants;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import org.json.JSONObject;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BiConsumer;
import java.util.function.Supplier;

/**
 * Unified native file, PDF, print, picker, clipboard-image, and haptics helper behind AndroidBridge.
 */
final class FileBridgeHelper {
    static final int REQUEST_FILE_PICK = 42;
    static final int REQUEST_EXPORT_SAVE = 44;
    static final int REQUEST_CAMERA_CAPTURE = 47;

    static final long MAX_EXPORT_BYTES = 256L * 1024 * 1024;
    static final int MAX_CLIPBOARD_IMAGE_BYTES = 12 * 1024 * 1024;
    static final int MAX_PDF_RENDER_WIDTH = 1800;
    private static final int MAX_PDF_RENDER_HEIGHT = 4096;
    private static final int MAX_OPEN_PDF_SESSIONS = 4;
    private static final int STREAM_BUFFER_SIZE = 64 * 1024;
    private static final long STALE_CACHE_MS = 24L * 60 * 60 * 1000;

    private final Activity activity;
    private final Supplier<WebView> webSupplier;
    private final BiConsumer<String, JSONObject> eventDispatcher;
    private final ClipboardManager clipboard;
    private final File exportsDir;
    private final File cameraDir;
    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService pdfExecutor = Executors.newSingleThreadExecutor();

    private final Object exportLock = new Object();
    private final Map<String, ExportSession> exportSessions = new LinkedHashMap<>();
    private final Object pdfLock = new Object();
    private final Map<String, PdfSession> pdfSessions = new LinkedHashMap<>();

    private PendingSave pendingSave;
    private ValueCallback<Uri[]> fileCallback;
    private Uri pendingCameraUri;
    private File pendingCameraFile;
    private volatile String nextFilePickerMode = "file";
    private volatile boolean destroyed;

    private static final class ExportSession {
        final String id;
        final String name;
        final String mimeType;
        final File file;
        BufferedOutputStream out;
        long bytesWritten;

        ExportSession(String id, String name, String mimeType, File file, BufferedOutputStream out) {
            this.id = id;
            this.name = name;
            this.mimeType = mimeType;
            this.file = file;
            this.out = out;
        }
    }

    private static final class PendingSave {
        final String id;
        final File file;
        final String toastOnSuccess;

        PendingSave(String id, File file, String toastOnSuccess) {
            this.id = id;
            this.file = file;
            this.toastOnSuccess = toastOnSuccess;
        }
    }

    private static final class PdfSession {
        final File file;
        final ParcelFileDescriptor pfd;
        final PdfRenderer renderer;
        final int pageCount;
        boolean closed;

        PdfSession(File file, ParcelFileDescriptor pfd, PdfRenderer renderer, int pageCount) {
            this.file = file;
            this.pfd = pfd;
            this.renderer = renderer;
            this.pageCount = pageCount;
        }

        synchronized void close() {
            if (closed) return;
            closed = true;
            try { renderer.close(); } catch (Exception ignored) { }
            try { pfd.close(); } catch (Exception ignored) { }
            if (file != null) file.delete();
        }
    }

    FileBridgeHelper(
            Activity activity,
            Supplier<WebView> webSupplier,
            BiConsumer<String, JSONObject> eventDispatcher
    ) {
        this.activity = activity;
        this.webSupplier = webSupplier;
        this.eventDispatcher = eventDispatcher;
        // Obtain ClipboardManager on the main thread so its internal Handler uses the main Looper.
        this.clipboard = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
        this.exportsDir = new File(activity.getCacheDir(), "exports");
        this.cameraDir = new File(activity.getCacheDir(), "camera");
        ioExecutor.execute(this::cleanupStaleCache);
    }

    boolean exportBegin(String id, String name, String mimeType) {
        if (destroyed || id == null || id.trim().isEmpty()) return false;
        String safeName = sanitizeFileName(name, "export.bin");
        String safeMime = sanitizeMimeType(mimeType, safeName);
        synchronized (exportLock) {
            ExportSession previous = exportSessions.remove(id);
            if (previous != null) closeAndDelete(previous);
            try {
                if (!exportsDir.isDirectory() && !exportsDir.mkdirs()) return false;
                String token = UUID.randomUUID().toString().replace("-", "").substring(0, 12);
                File file = new File(exportsDir, token + "-" + safeName);
                String canonicalDir = exportsDir.getCanonicalPath();
                String canonicalFile = file.getCanonicalPath();
                if (!canonicalFile.startsWith(canonicalDir + File.separator)) return false;
                BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(file), STREAM_BUFFER_SIZE);
                exportSessions.put(id, new ExportSession(id, safeName, safeMime, file, out));
                return true;
            } catch (Exception error) {
                return false;
            }
        }
    }

    boolean exportChunk(String id, String base64Chunk) {
        if (destroyed || id == null || base64Chunk == null) return false;
        synchronized (exportLock) {
            ExportSession session = exportSessions.get(id);
            if (session == null || session.out == null) return false;
            try {
                if (base64Chunk.isEmpty()) return true;
                byte[] decoded = Base64.decode(base64Chunk, Base64.DEFAULT);
                if (session.bytesWritten + decoded.length > MAX_EXPORT_BYTES) {
                    exportSessions.remove(id);
                    closeAndDelete(session);
                    return false;
                }
                session.out.write(decoded);
                session.bytesWritten += decoded.length;
                return true;
            } catch (Exception error) {
                exportSessions.remove(id);
                closeAndDelete(session);
                return false;
            }
        }
    }

    void exportFinish(String id, String action) {
        if (destroyed || id == null) return;
        ExportSession session;
        synchronized (exportLock) {
            session = exportSessions.remove(id);
        }
        if (session == null) {
            emitExportEvent(id, "error", null, "导出会话不存在");
            return;
        }
        try {
            if (session.out != null) {
                session.out.flush();
                session.out.close();
                session.out = null;
            }
        } catch (Exception error) {
            closeAndDelete(session);
            emitExportEvent(id, "error", null, "写入临时文件失败");
            return;
        }

        String normalizedAction = action == null ? "save" : action.trim().toLowerCase(Locale.ROOT);
        switch (normalizedAction) {
            case "gallery":
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    saveToGallery(session);
                } else {
                    launchCreateDocument(session.id, session.file, session.name, session.mimeType, null);
                }
                break;
            case "open":
                openWithExternalApp(session);
                break;
            case "pdf_init":
                initPdfSession(session);
                break;
            case "save":
            default:
                launchCreateDocument(session.id, session.file, session.name, session.mimeType, null);
                break;
        }
    }

    void exportCancel(String id) {
        if (id == null) return;
        ExportSession session;
        synchronized (exportLock) {
            session = exportSessions.remove(id);
        }
        if (session != null) closeAndDelete(session);
    }

    /** Legacy single-shot download bridge kept for backward compatibility. */
    void saveDownload(String name, String base64) {
        if (destroyed) return;
        ioExecutor.execute(() -> {
            if (destroyed) return;
            if (base64 == null || base64.length() > 72_000_000) {
                toast("导出文件过大，请减少附件后重试");
                return;
            }
            String safeName = sanitizeFileName(name, "export.zip");
            boolean isMarkdown = safeName.toLowerCase(Locale.ROOT).endsWith(".md");
            String mime = isMarkdown ? "text/markdown" : "application/zip";
            String successToast = isMarkdown ? "对话已导出" : "历史记录已保存";
            String id = "legacy-" + UUID.randomUUID();
            if (!exportBegin(id, safeName, mime)) {
                toast("导出失败，请重试");
                return;
            }
            try {
                // Feed base64 in 256KB-aligned chunks (multiple of 4 chars) to keep peak heap small.
                String clean = containsWhitespace(base64) ? base64.replaceAll("\\s+", "") : base64;
                final int sliceChars = 262_144;
                for (int offset = 0; offset < clean.length(); offset += sliceChars) {
                    int end = Math.min(clean.length(), offset + sliceChars);
                    if (!exportChunk(id, clean.substring(offset, end))) {
                        exportCancel(id);
                        toast("导出失败，请重试");
                        return;
                    }
                }
                ExportSession session;
                synchronized (exportLock) {
                    session = exportSessions.remove(id);
                }
                if (session == null) {
                    toast("导出失败，请重试");
                    return;
                }
                if (session.out != null) {
                    session.out.flush();
                    session.out.close();
                    session.out = null;
                }
                launchCreateDocument(session.id, session.file, session.name, session.mimeType, successToast);
            } catch (Exception error) {
                exportCancel(id);
                toast("导出失败，请重试");
            }
        });
    }

    private void launchCreateDocument(String id, File file, String safeName, String mime, String toastOnSuccess) {
        activity.runOnUiThread(() -> {
            if (destroyed || activity.isDestroyed() || activity.isFinishing()) {
                file.delete();
                return;
            }
            if (pendingSave != null) {
                file.delete();
                if (toastOnSuccess != null) toast("请先完成上一次导出");
                emitExportEvent(id, "error", null, "请先完成上一次导出");
                return;
            }
            pendingSave = new PendingSave(id, file, toastOnSuccess);
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(mime)
                    .putExtra(Intent.EXTRA_TITLE, safeName);
            try {
                activity.startActivityForResult(intent, REQUEST_EXPORT_SAVE);
            } catch (Exception error) {
                pendingSave = null;
                file.delete();
                if (toastOnSuccess != null) toast("无法打开保存位置");
                emitExportEvent(id, "error", null, "无法打开保存位置");
            }
        });
    }

    private void saveToGallery(ExportSession session) {
        ioExecutor.execute(() -> {
            if (destroyed) {
                session.file.delete();
                return;
            }
            String imageMime = resolveImageMime(session.mimeType, session.name);
            String displayName = ensureExtension(session.name, imageMime);
            ContentResolver resolver = activity.getContentResolver();
            Uri itemUri = null;
            try {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                    launchCreateDocument(session.id, session.file, displayName, imageMime, null);
                    return;
                }
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME, displayName);
                values.put(MediaStore.Images.Media.MIME_TYPE, imageMime);
                values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Quovia");
                values.put(MediaStore.Images.Media.IS_PENDING, 1);

                Uri collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                itemUri = resolver.insert(collection, values);
                if (itemUri == null) throw new IOException("无法创建相册图片条目");

                try (InputStream in = new FileInputStream(session.file);
                     OutputStream out = resolver.openOutputStream(itemUri)) {
                    if (out == null) throw new IOException("无法写入相册文件");
                    copyStream(in, out);
                }

                ContentValues ready = new ContentValues();
                ready.put(MediaStore.Images.Media.IS_PENDING, 0);
                resolver.update(itemUri, ready, null, null);
                emitExportEvent(session.id, "saved", null, "已保存到相册");
            } catch (Exception error) {
                if (itemUri != null) {
                    try { resolver.delete(itemUri, null, null); } catch (Exception ignored) { }
                }
                emitExportEvent(session.id, "error", null, "保存到相册失败");
            } finally {
                session.file.delete();
            }
        });
    }

    private void openWithExternalApp(ExportSession session) {
        activity.runOnUiThread(() -> {
            if (destroyed || activity.isDestroyed() || activity.isFinishing()) {
                session.file.delete();
                return;
            }
            try {
                Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".updates", session.file);
                Intent intent = new Intent(Intent.ACTION_VIEW)
                        .setDataAndType(uri, session.mimeType)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                intent.setClipData(ClipData.newRawUri(session.name, uri));
                activity.startActivity(intent);
                emitExportEvent(session.id, "saved", null, "已调用系统应用打开");
            } catch (ActivityNotFoundException error) {
                session.file.delete();
                emitExportEvent(session.id, "error", null, "未找到可打开此文件的应用");
            } catch (Exception error) {
                session.file.delete();
                emitExportEvent(session.id, "error", null, "无法打开文件");
            }
        });
    }

    private void initPdfSession(ExportSession session) {
        pdfExecutor.execute(() -> {
            if (destroyed) {
                session.file.delete();
                return;
            }
            ParcelFileDescriptor pfd = null;
            PdfRenderer renderer = null;
            try {
                pfd = ParcelFileDescriptor.open(session.file, ParcelFileDescriptor.MODE_READ_ONLY);
                renderer = new PdfRenderer(pfd);
                int pageCount = renderer.getPageCount();
                PdfSession pdfSession = new PdfSession(session.file, pfd, renderer, pageCount);
                synchronized (pdfLock) {
                    PdfSession previous = pdfSessions.put(session.id, pdfSession);
                    if (previous != null) previous.close();
                    while (pdfSessions.size() > MAX_OPEN_PDF_SESSIONS) {
                        Iterator<Map.Entry<String, PdfSession>> it = pdfSessions.entrySet().iterator();
                        if (!it.hasNext()) break;
                        Map.Entry<String, PdfSession> oldest = it.next();
                        if (session.id.equals(oldest.getKey())) break;
                        it.remove();
                        oldest.getValue().close();
                    }
                }
                emitExportEvent(session.id, "ready", pageCount, null);
            } catch (Exception error) {
                if (renderer != null) {
                    try { renderer.close(); } catch (Exception ignored) { }
                }
                if (pfd != null) {
                    try { pfd.close(); } catch (Exception ignored) { }
                }
                session.file.delete();
                emitExportEvent(session.id, "error", null, "无法解析该 PDF 文件");
            }
        });
    }

    void renderPdfPage(String id, int pageIndex, int maxWidth) {
        if (destroyed || id == null) return;
        pdfExecutor.execute(() -> {
            if (destroyed) return;
            PdfSession session;
            synchronized (pdfLock) {
                session = pdfSessions.get(id);
            }
            if (session == null) {
                emitPdfError(id, pageIndex, 0, "PDF 预览会话已关闭");
                return;
            }
            synchronized (session) {
                if (session.closed) {
                    emitPdfError(id, pageIndex, 0, "PDF 预览会话已关闭");
                    return;
                }
                if (pageIndex < 0 || pageIndex >= session.pageCount) {
                    emitPdfError(id, pageIndex, session.pageCount, "PDF 页码超出范围");
                    return;
                }
                Bitmap bitmap = null;
                try (PdfRenderer.Page page = session.renderer.openPage(pageIndex)) {
                    int targetMaxW = maxWidth <= 0 ? 1080 : Math.min(maxWidth, MAX_PDF_RENDER_WIDTH);
                    int pageW = Math.max(1, page.getWidth());
                    int pageH = Math.max(1, page.getHeight());
                    float scale = (float) targetMaxW / (float) pageW;
                    int width = Math.max(1, Math.round(pageW * scale));
                    int height = Math.max(1, Math.round(pageH * scale));
                    if (height > MAX_PDF_RENDER_HEIGHT) {
                        scale = (float) MAX_PDF_RENDER_HEIGHT / (float) pageH;
                        width = Math.max(1, Math.round(pageW * scale));
                        height = MAX_PDF_RENDER_HEIGHT;
                    }
                    bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
                    bitmap.eraseColor(Color.WHITE);
                    page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    ByteArrayOutputStream encoded = new ByteArrayOutputStream();
                    if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 88, encoded)) {
                        throw new IOException("PDF 页面图像压缩失败");
                    }
                    String dataUrl = "data:image/jpeg;base64," + Base64.encodeToString(encoded.toByteArray(), Base64.NO_WRAP);
                    JSONObject detail = new JSONObject();
                    detail.put("id", id);
                    detail.put("pageIndex", pageIndex);
                    detail.put("pageCount", session.pageCount);
                    detail.put("dataUrl", dataUrl);
                    detail.put("width", width);
                    detail.put("height", height);
                    eventDispatcher.accept("quovia-pdf", detail);
                } catch (Throwable error) {
                    emitPdfError(id, pageIndex, session.pageCount, "PDF 页面渲染失败");
                } finally {
                    if (bitmap != null) bitmap.recycle();
                }
            }
        });
    }

    void closePdf(String id) {
        if (id == null) return;
        PdfSession session;
        synchronized (pdfLock) {
            session = pdfSessions.remove(id);
        }
        if (session != null) {
            pdfExecutor.execute(session::close);
        }
    }

    void printCurrentChat(String title) {
        String safeTitle = sanitizeFileName(title, "Quovia-对话");
        activity.runOnUiThread(() -> {
            WebView web = webSupplier.get();
            if (destroyed || activity.isDestroyed() || activity.isFinishing() || web == null) return;
            try {
                PrintManager printManager = (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
                if (printManager == null) {
                    toast("当前设备不支持 PDF 打印导出");
                    return;
                }
                PrintDocumentAdapter adapter = web.createPrintDocumentAdapter(safeTitle);
                PrintAttributes attributes = new PrintAttributes.Builder()
                        .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                        .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                        .build();
                printManager.print(safeTitle, adapter, attributes);
            } catch (Exception error) {
                toast("无法启动 PDF 导出");
            }
        });
    }

    void setNextFilePickerMode(String mode) {
        if ("camera".equals(mode) || "gallery".equals(mode) || "file".equals(mode)) {
            nextFilePickerMode = mode;
        } else {
            nextFilePickerMode = "file";
        }
    }

    boolean onShowFileChooser(ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
        cancelPendingFileChooser();
        fileCallback = callback;
        String mode = nextFilePickerMode;
        nextFilePickerMode = "file";
        boolean allowMultiple = params != null && params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;

        if ("camera".equals(mode)) {
            return launchCameraCapture();
        }
        if ("gallery".equals(mode)) {
            return launchGalleryPicker(allowMultiple);
        }
        return launchDocumentPicker(allowMultiple);
    }

    private boolean launchCameraCapture() {
        try {
            if (!cameraDir.isDirectory() && !cameraDir.mkdirs()) {
                throw new IOException("无法创建相机缓存目录");
            }
            String fileName = "IMG_" + System.currentTimeMillis() + "_"
                    + UUID.randomUUID().toString().replace("-", "").substring(0, 6) + ".jpg";
            File photoFile = new File(cameraDir, fileName);
            Uri photoUri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".updates", photoFile);
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, photoUri);
            intent.setClipData(ClipData.newRawUri("camera", photoUri));
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            pendingCameraFile = photoFile;
            pendingCameraUri = photoUri;
            activity.startActivityForResult(intent, REQUEST_CAMERA_CAPTURE);
            return true;
        } catch (Exception error) {
            if (pendingCameraFile != null) pendingCameraFile.delete();
            pendingCameraFile = null;
            pendingCameraUri = null;
            if (fileCallback != null) {
                fileCallback.onReceiveValue(null);
                fileCallback = null;
            }
            toast("无法打开系统相机");
            return true;
        }
    }

    private boolean launchGalleryPicker(boolean allowMultiple) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Intent pickIntent = new Intent(MediaStore.ACTION_PICK_IMAGES);
            pickIntent.setType("image/*");
            if (allowMultiple) {
                int maxLimit = Math.min(50, MediaStore.getPickImagesMaxLimit());
                if (maxLimit > 1) {
                    pickIntent.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, maxLimit);
                }
            }
            try {
                activity.startActivityForResult(pickIntent, REQUEST_FILE_PICK);
                return true;
            } catch (ActivityNotFoundException ignored) {
                // Fallback to ACTION_GET_CONTENT below on ROMs without system photo picker.
            } catch (Exception error) {
                if (fileCallback != null) {
                    fileCallback.onReceiveValue(null);
                    fileCallback = null;
                }
                toast("无法打开相册");
                return true;
            }
        }
        Intent fallback = new Intent(Intent.ACTION_GET_CONTENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("image/*");
        fallback.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMultiple);
        try {
            activity.startActivityForResult(fallback, REQUEST_FILE_PICK);
        } catch (Exception error) {
            if (fileCallback != null) {
                fileCallback.onReceiveValue(null);
                fileCallback = null;
            }
            toast("无法打开相册");
        }
        return true;
    }

    private boolean launchDocumentPicker(boolean allowMultiple) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMultiple);
        try {
            activity.startActivityForResult(intent, REQUEST_FILE_PICK);
        } catch (Exception error) {
            if (fileCallback != null) {
                fileCallback.onReceiveValue(null);
                fileCallback = null;
            }
            toast("无法打开文件选择器");
        }
        return true;
    }

    boolean onActivityResult(int code, int result, Intent data) {
        if (code == REQUEST_CAMERA_CAPTURE) {
            ValueCallback<Uri[]> callback = fileCallback;
            Uri photoUri = pendingCameraUri;
            File photoFile = pendingCameraFile;
            fileCallback = null;
            pendingCameraUri = null;
            pendingCameraFile = null;
            if (callback != null) {
                if (result == Activity.RESULT_OK && photoUri != null && photoFile != null
                        && photoFile.exists() && photoFile.length() > 0) {
                    callback.onReceiveValue(new Uri[]{photoUri});
                } else {
                    if (photoFile != null) photoFile.delete();
                    callback.onReceiveValue(null);
                }
            } else if (photoFile != null) {
                photoFile.delete();
            }
            return true;
        }
        if (code == REQUEST_FILE_PICK) {
            if (fileCallback != null) {
                ArrayList<Uri> uris = new ArrayList<>();
                if (result == Activity.RESULT_OK && data != null) {
                    if (data.getClipData() != null) {
                        for (int i = 0; i < data.getClipData().getItemCount(); i++) {
                            Uri uri = data.getClipData().getItemAt(i).getUri();
                            if (uri != null) uris.add(uri);
                        }
                    } else if (data.getData() != null) {
                        uris.add(data.getData());
                    }
                }
                fileCallback.onReceiveValue(uris.isEmpty() ? null : uris.toArray(new Uri[0]));
                fileCallback = null;
            }
            return true;
        }
        if (code == REQUEST_EXPORT_SAVE) {
            PendingSave save = pendingSave;
            pendingSave = null;
            if (save == null) return true;
            if (result != Activity.RESULT_OK || data == null || data.getData() == null) {
                save.file.delete();
                emitExportEvent(save.id, "cancelled", null, "已取消保存");
                return true;
            }
            Uri destination = data.getData();
            ioExecutor.execute(() -> {
                try (InputStream in = new FileInputStream(save.file);
                     OutputStream out = activity.getContentResolver().openOutputStream(destination)) {
                    if (out == null) throw new IOException("无法打开目标文件");
                    copyStream(in, out);
                    if (save.toastOnSuccess != null) toast(save.toastOnSuccess);
                    emitExportEvent(save.id, "saved", null, "已保存");
                } catch (Exception error) {
                    if (save.toastOnSuccess != null) toast("保存失败，请重试");
                    emitExportEvent(save.id, "error", null, "保存失败，请重试");
                } finally {
                    save.file.delete();
                }
            });
            return true;
        }
        return false;
    }

    String getClipboardImage() {
        if (destroyed || clipboard == null) return "";
        try {
            if (!clipboard.hasPrimaryClip()) return "";
            ClipData clip = clipboard.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) return "";
            ContentResolver resolver = activity.getContentResolver();
            Uri imageUri = null;
            String mimeType = null;
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri candidate = clip.getItemAt(i).getUri();
                if (candidate == null) continue;
                String detected = resolver.getType(candidate);
                if (detected == null || !detected.startsWith("image/")) {
                    detected = findImageMimeInDescription(clip.getDescription());
                }
                if (detected != null && detected.startsWith("image/")) {
                    imageUri = candidate;
                    mimeType = detected;
                    break;
                }
            }
            if (imageUri == null || mimeType == null) return "";

            String displayName = null;
            try (Cursor cursor = resolver.query(
                    imageUri,
                    new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE},
                    null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                        displayName = cursor.getString(nameIdx);
                    }
                    int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx) && cursor.getLong(sizeIdx) > MAX_CLIPBOARD_IMAGE_BYTES) {
                        return "";
                    }
                }
            } catch (Exception ignored) { }

            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream in = resolver.openInputStream(imageUri)) {
                if (in == null) return "";
                byte[] buffer = new byte[32 * 1024];
                int read;
                int total = 0;
                while ((read = in.read(buffer)) != -1) {
                    total += read;
                    if (total > MAX_CLIPBOARD_IMAGE_BYTES) return "";
                    bytes.write(buffer, 0, read);
                }
            }
            if (bytes.size() == 0) return "";

            String safeName = sanitizeFileName(displayName, "clipboard" + extensionForImageMime(mimeType));
            JSONObject result = new JSONObject();
            result.put("name", safeName);
            result.put("mimeType", mimeType);
            result.put("base64", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
            return result.toString();
        } catch (Exception ignored) {
            return "";
        }
    }

    void hapticFeedback(String kind) {
        final int constant;
        String normalized = kind == null ? "light" : kind.trim().toLowerCase(Locale.ROOT);
        switch (normalized) {
            case "medium":
                constant = HapticFeedbackConstants.VIRTUAL_KEY;
                break;
            case "heavy":
                constant = HapticFeedbackConstants.LONG_PRESS;
                break;
            case "confirm":
                constant = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                        ? HapticFeedbackConstants.CONFIRM
                        : HapticFeedbackConstants.CONTEXT_CLICK;
                break;
            case "reject":
                constant = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                        ? HapticFeedbackConstants.REJECT
                        : HapticFeedbackConstants.LONG_PRESS;
                break;
            case "light":
            default:
                constant = HapticFeedbackConstants.CLOCK_TICK;
                break;
        }
        activity.runOnUiThread(() -> {
            WebView web = webSupplier.get();
            if (!destroyed && !activity.isDestroyed() && web != null) {
                web.performHapticFeedback(constant);
            }
        });
    }

    void cancelPendingFileChooser() {
        if (fileCallback != null) {
            fileCallback.onReceiveValue(null);
            fileCallback = null;
        }
        if (pendingCameraFile != null) {
            pendingCameraFile.delete();
            pendingCameraFile = null;
        }
        pendingCameraUri = null;
    }

    /** Clears active sessions on WebView renderer crash while keeping executors reusable. */
    void cleanupTransientState() {
        cancelPendingFileChooser();
        nextFilePickerMode = "file";
        synchronized (exportLock) {
            for (ExportSession session : exportSessions.values()) closeAndDelete(session);
            exportSessions.clear();
        }
        ArrayList<PdfSession> toClose;
        synchronized (pdfLock) {
            toClose = new ArrayList<>(pdfSessions.values());
            pdfSessions.clear();
        }
        if (!toClose.isEmpty()) {
            pdfExecutor.execute(() -> {
                for (PdfSession s : toClose) s.close();
            });
        }
    }

    void destroy() {
        destroyed = true;
        cleanupTransientState();
        if (pendingSave != null) {
            pendingSave.file.delete();
            pendingSave = null;
        }
        ioExecutor.shutdown();
        pdfExecutor.shutdown();
    }

    private void emitExportEvent(String id, String status, Integer pageCount, String message) {
        JSONObject detail = new JSONObject();
        try {
            detail.put("id", id);
            detail.put("status", status);
            if (pageCount != null) detail.put("pageCount", pageCount);
            if (message != null) detail.put("message", message);
        } catch (Exception ignored) { return; }
        eventDispatcher.accept("quovia-export", detail);
    }

    private void emitPdfError(String id, int pageIndex, int pageCount, String error) {
        JSONObject detail = new JSONObject();
        try {
            detail.put("id", id);
            detail.put("pageIndex", pageIndex);
            detail.put("pageCount", pageCount);
            detail.put("error", error);
        } catch (Exception ignored) { return; }
        eventDispatcher.accept("quovia-pdf", detail);
    }

    private void toast(String message) {
        activity.runOnUiThread(() -> {
            if (!activity.isDestroyed()) Toast.makeText(activity, message, Toast.LENGTH_LONG).show();
        });
    }

    private void cleanupStaleCache() {
        long cutoff = System.currentTimeMillis() - STALE_CACHE_MS;
        pruneOldFiles(exportsDir, cutoff);
        pruneOldFiles(cameraDir, cutoff);
    }

    private static void pruneOldFiles(File dir, long cutoffMs) {
        if (!dir.isDirectory()) return;
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File file : files) {
            if (file.isFile() && file.lastModified() < cutoffMs) {
                file.delete();
            }
        }
    }

    private static void closeAndDelete(ExportSession session) {
        if (session.out != null) {
            try { session.out.close(); } catch (Exception ignored) { }
            session.out = null;
        }
        if (session.file != null) session.file.delete();
    }

    private static void copyStream(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[STREAM_BUFFER_SIZE];
        int count;
        while ((count = in.read(buffer)) != -1) {
            out.write(buffer, 0, count);
        }
        out.flush();
    }

    private static boolean containsWhitespace(String text) {
        for (int i = 0; i < text.length(); i++) {
            if (Character.isWhitespace(text.charAt(i))) return true;
        }
        return false;
    }

    private static String findImageMimeInDescription(ClipDescription description) {
        if (description == null) return null;
        for (int i = 0; i < description.getMimeTypeCount(); i++) {
            String mime = description.getMimeType(i);
            if (mime != null && mime.startsWith("image/")) return mime;
        }
        return null;
    }

    static String sanitizeFileName(String raw, String fallback) {
        if (raw == null || raw.trim().isEmpty()) return fallback;
        String base = raw.replace('\\', '/');
        int slash = base.lastIndexOf('/');
        if (slash >= 0) base = base.substring(slash + 1);
        String cleaned = base.replaceAll("[\\x00-\\x1F:*?\"<>|]+", "_").trim();
        while (cleaned.startsWith(".")) cleaned = cleaned.substring(1).trim();
        if (cleaned.isEmpty() || ".".equals(cleaned) || "..".equals(cleaned)) return fallback;
        if (cleaned.length() > 100) {
            int dot = cleaned.lastIndexOf('.');
            if (dot > 0 && cleaned.length() - dot <= 12) {
                String ext = cleaned.substring(dot);
                cleaned = cleaned.substring(0, 100 - ext.length()) + ext;
            } else {
                cleaned = cleaned.substring(0, 100);
            }
        }
        return cleaned;
    }

    private static String sanitizeMimeType(String mimeType, String fileName) {
        if (mimeType != null) {
            String trimmed = mimeType.trim();
            int semi = trimmed.indexOf(';');
            if (semi >= 0) trimmed = trimmed.substring(0, semi).trim();
            if (!trimmed.isEmpty() && trimmed.contains("/") && !"*/*".equals(trimmed)) {
                return trimmed;
            }
        }
        int dot = fileName.lastIndexOf('.');
        if (dot >= 0 && dot + 1 < fileName.length()) {
            String ext = fileName.substring(dot + 1).toLowerCase(Locale.ROOT);
            if ("md".equals(ext)) return "text/markdown";
            if ("pdf".equals(ext)) return "application/pdf";
            String guessed = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if (guessed != null && !guessed.isEmpty()) return guessed;
        }
        return "application/octet-stream";
    }

    static String resolveImageMime(String mimeType, String fileName) {
        if (mimeType != null) {
            String trimmed = mimeType.trim().toLowerCase(Locale.ROOT);
            int semi = trimmed.indexOf(';');
            if (semi >= 0) trimmed = trimmed.substring(0, semi).trim();
            if (trimmed.startsWith("image/") && !trimmed.equals("image/*")) {
                return trimmed;
            }
        }
        String lower = fileName == null ? "" : fileName.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".bmp")) return "image/bmp";
        return "image/png";
    }

    static String extensionForImageMime(String mimeType) {
        if ("image/jpeg".equals(mimeType)) return ".jpg";
        if ("image/webp".equals(mimeType)) return ".webp";
        if ("image/gif".equals(mimeType)) return ".gif";
        return ".png";
    }

    static String ensureExtension(String fileName, String imageMime) {
        String lower = fileName.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg")
                || lower.endsWith(".webp") || lower.endsWith(".gif")) {
            return fileName;
        }
        return fileName + extensionForImageMime(imageMime);
    }
}
