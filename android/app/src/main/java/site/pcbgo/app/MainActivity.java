package site.pcbgo.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

/**
 * PCBgo for Android: the full CircuitPilot web app (https://pcbgo.site) in a WebView, with what a browser tab lacks on a
 * phone: exports saved to Downloads (also blob: / data: files the app makes), file upload (photos, PDFs, projects),
 * the GitHub sign-in kept inside the app, the back button, a retry page when there is no internet, and Bluetooth
 * (BleBridge) for the Live data page: a WebView has no Web Bluetooth.
 */
public class MainActivity extends Activity {
    static final String HOME = "https://pcbgo.site/";
    static final int PICK = 41;
    WebView web;
    ProgressBar bar;
    ValueCallback<Uri[]> pending;
    BleBridge ble;
    /** true: pcbgo.site is served from the copy inside the APK (the live site did not answer) */
    volatile boolean bundled = true;
    volatile boolean loaded = false;
    final android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(bar, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 8));
        setContentView(root);
        // Android 15 draws apps edge to edge: keep the page clear of the status bar, the navigation bar and the keyboard
        if (Build.VERSION.SDK_INT >= 30) root.setOnApplyWindowInsetsListener((v, in) -> {
            android.graphics.Insets b = in.getInsets(android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.ime() | android.view.WindowInsets.Type.displayCutout());
            v.setPadding(b.left, b.top, b.right, b.bottom);
            return android.view.WindowInsets.CONSUMED;
        });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);           // projects, settings and keys live in localStorage / IndexedDB
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setCacheMode(isOnline() ? WebSettings.LOAD_DEFAULT : WebSettings.LOAD_CACHE_ELSE_NETWORK);
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        s.setUserAgentString(s.getUserAgentString() + " PCBgoAndroid/" + BuildConfigVersion.name(this));
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.addJavascriptInterface(new Bridge(), "PCBgoAndroid");
        web.addJavascriptInterface(ble = new BleBridge(this, web), "PCBgoBLE");      // Bluetooth for the Live data page

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                String host = u.getHost() == null ? "" : u.getHost();
                String scheme = u.getScheme() == null ? "" : u.getScheme();
                // the app and the GitHub sign-in stay inside; every other link opens in the phone's browser / app
                if (scheme.equals("https") && (host.endsWith("pcbgo.site") || host.equals("github.com") || host.endsWith(".github.com"))) return false;
                if (scheme.equals("blob") || scheme.equals("data") || scheme.equals("about")) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException e) { toast("No app can open " + u); }
                return true;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return bundled ? fromApk(r) : null;
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                if (url != null && url.startsWith(HOME)) loaded = true;
                bar.setVisibility(View.GONE);
                v.evaluateJavascript(DOWNLOAD_HOOK, null);
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (!r.isForMainFrame()) return;
                // the live site did not load: the copy inside the APK (unless that is what failed)
                if (!bundled && r.getUrl().toString().startsWith(HOME)) { useApkCopy("pcbgo.site did not load"); return; }
                v.loadDataWithBaseURL(HOME, OFFLINE, "text/html", "utf-8", null);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView v, int p) {
                bar.setVisibility(p < 100 ? View.VISIBLE : View.GONE);
                bar.setProgress(p);
            }

            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (pending != null) pending.onReceiveValue(null);
                pending = cb;
                Intent i = p.createIntent();
                i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                // accept="…" lists like ".json,.kicad_pcb" are not MIME types: let the user pick any file
                i.setType("*/*");
                try { startActivityForResult(Intent.createChooser(i, "Choose a file"), PICK); }
                catch (ActivityNotFoundException e) { pending = null; toast("No file picker found"); return false; }
                return true;
            }
        });
        // plain http(s) downloads (rare: the app makes most files in the page, which the hook below catches)
        web.setDownloadListener((url, ua, disposition, mime, length) -> {
            if (url.startsWith("blob:") || url.startsWith("data:")) {
                web.evaluateJavascript("window.__pcbgoSave&&window.__pcbgoSave(" + jsString(url) + ",'')", null);
                return;
            }
            try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (ActivityNotFoundException e) { toast("Cannot download " + url); }
        });
        if (Build.VERSION.SDK_INT >= 29) web.setForceDarkAllowed(false);   // the site has its own dark theme

        Uri link = getIntent().getData();
        if (state != null) { web.restoreState(state); return; }
        final String start = link != null ? link.toString() : HOME;
        // does the live site answer quickly? then it is used (newest version); else the copy inside the APK at once
        // the app opens from the copy inside the APK: instant and independent of the network (on some networks the
        // live pcbgo.site stalls and showed a white page); AI, part search and sign-in still use the internet
        bundled = true;
        web.loadUrl(start);
        checkForUpdate();
    }

    /** a newer PCBgo APK on GitHub (latest release)? offer it once per version */
    void checkForUpdate() {
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL("https://api.github.com/repos/Abdelhayali/CircuitPilot/releases/latest").openConnection();
                c.setConnectTimeout(8000); c.setReadTimeout(10000); c.setRequestProperty("Accept", "application/vnd.github+json");
                if (c.getResponseCode() != 200) return;
                String body = new String(readAll(c.getInputStream()), "UTF-8"); c.disconnect();
                java.util.regex.Matcher m = java.util.regex.Pattern.compile("\"tag_name\"\\s*:\\s*\"v?([0-9.]+)\"").matcher(body);
                if (!m.find() || !body.contains("PCBgo-Android.apk")) return;
                final String latest = m.group(1), mine = BuildConfigVersion.name(this);
                android.content.SharedPreferences sp = getSharedPreferences("pcbgo", MODE_PRIVATE);
                if (newer(latest, mine) && !latest.equals(sp.getString("skip", ""))) ui.post(() -> new AlertDialog.Builder(this)
                        .setTitle("PCBgo " + latest + " is available")
                        .setMessage("You have " + mine + ". Download the new APK and install it over this one (your projects stay).")
                        .setPositiveButton("Download", (d, w) -> { try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/Abdelhayali/CircuitPilot/releases/latest/download/PCBgo-Android.apk"))); } catch (Exception e) { } })
                        .setNeutralButton("Skip this version", (d, w) -> sp.edit().putString("skip", latest).apply())
                        .setNegativeButton("Later", null).show());
            } catch (Exception ignored) { }
        }).start();
    }

    static byte[] readAll(InputStream in) throws java.io.IOException {
        java.io.ByteArrayOutputStream o = new java.io.ByteArrayOutputStream(); byte[] b = new byte[8192]; int n;
        while ((n = in.read(b)) > 0) o.write(b, 0, n); return o.toByteArray();
    }

    /** "2026.12.3.1" newer than "2026.12.02.2"? (numbers compared part by part) */
    static boolean newer(String a, String b) {
        String[] x = a.split("\\."), y = b.split("\\.");
        for (int k = 0; k < Math.max(x.length, y.length); k++) {
            int p = k < x.length ? Integer.parseInt(x[k]) : 0, q = k < y.length ? Integer.parseInt(y[k].replaceAll("[^0-9]", "").isEmpty() ? "0" : y[k].replaceAll("[^0-9]", "")) : 0;
            if (p != q) return p > q;
        }
        return false;
    }

    void useApkCopy(String why) {
        if (bundled) return;
        bundled = true;
        toast(why + ": opened the copy inside the app. AI and part search need the internet.");
        web.stopLoading();
        web.clearCache(false);
        web.loadUrl(HOME);
    }

    static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put("html", "text/html"); MIME.put("js", "application/javascript"); MIME.put("mjs", "application/javascript");
        MIME.put("css", "text/css"); MIME.put("json", "application/json"); MIME.put("txt", "text/plain");
        MIME.put("wasm", "application/wasm"); MIME.put("svg", "image/svg+xml"); MIME.put("png", "image/png");
    }

    /** a GET for https://pcbgo.site/<path> answered from assets/www/<path>; null (= the network) when not in the APK */
    WebResourceResponse fromApk(WebResourceRequest r) {
        Uri u = r.getUrl();
        String host = u.getHost() == null ? "" : u.getHost();
        if (!"GET".equals(r.getMethod()) || !(host.equals("pcbgo.site") || host.equals("www.pcbgo.site"))) return null;
        String path = u.getPath() == null || u.getPath().equals("/") ? "/index.html" : u.getPath();
        if (path.contains("..")) return null;
        // GitHub Pages has no server API: answer "not found" at once (a stalled network would leave the app waiting)
        if (path.startsWith("/api/")) {
            Map<String, String> h = new HashMap<>(); h.put("Cache-Control", "no-store");
            return new WebResourceResponse("application/json", "utf-8", 404, "Not Found", h, new java.io.ByteArrayInputStream("{}".getBytes()));
        }
        try {
            InputStream in = getAssets().open("www" + path);
            String ext = path.substring(path.lastIndexOf('.') + 1).toLowerCase();
            String mime = MIME.containsKey(ext) ? MIME.get(ext) : "application/octet-stream";
            WebResourceResponse res = new WebResourceResponse(mime, mime.startsWith("text") || mime.endsWith("javascript") || mime.endsWith("json") ? "utf-8" : null, in);
            Map<String, String> h = new HashMap<>(); h.put("Cache-Control", "no-store"); res.setResponseHeaders(h);
            return res;
        } catch (Exception e) {
            return null;
        }
    }

    // a link to pcbgo.site (or the GitHub sign-in coming back) while the app is open
    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        if (i.getData() != null) web.loadUrl(i.getData().toString());
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] results) {
        super.onRequestPermissionsResult(req, perms, results);
        if (req == BleBridge.PERMISSION && ble != null) ble.onPermission();
    }

    @Override
    protected void onDestroy() {
        if (ble != null) ble.destroy();
        super.onDestroy();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else new AlertDialog.Builder(this).setMessage("Close PCBgo?").setPositiveButton("Close", (d, w) -> finish()).setNegativeButton("Stay", null).show();
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != PICK || pending == null) return;
        Uri[] out = null;
        if (res == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                out = new Uri[data.getClipData().getItemCount()];
                for (int k = 0; k < out.length; k++) out[k] = data.getClipData().getItemAt(k).getUri();
            } else if (data.getData() != null) out = new Uri[]{data.getData()};
        }
        pending.onReceiveValue(out);
        pending = null;
    }

    boolean isOnline() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (cm == null) return true;
        NetworkCapabilities c = cm.getNetworkCapabilities(cm.getActiveNetwork());
        return c != null && c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    void toast(String m) { runOnUiThread(() -> Toast.makeText(this, m, Toast.LENGTH_LONG).show()); }

    static String jsString(String s) { return "'" + s.replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n") + "'"; }

    /** Called from the page: a file the web app made (export, Gerbers, PDF …) as base64 → saved to Downloads. */
    class Bridge {
        @JavascriptInterface
        public void save(String name, String mime, String base64) {
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                String n = (name == null || name.isEmpty()) ? "pcbgo-file" : name.replaceAll("[\\\\/:*?\"<>|]+", "_");
                if (mime == null || mime.isEmpty() || mime.equals("application/octet-stream")) {
                    String ext = MimeTypeMap.getFileExtensionFromUrl(n.replace(' ', '_'));
                    String m = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
                    mime = m != null ? m : "application/octet-stream";
                }
                Uri uri;
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Downloads.DISPLAY_NAME, n);
                    v.put(MediaStore.Downloads.MIME_TYPE, mime);
                    v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/PCBgo");
                    uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) throw new Exception("could not create the file");
                    try (OutputStream o = getContentResolver().openOutputStream(uri)) { o.write(data); }
                } else {
                    File dir = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "PCBgo");
                    if (!dir.exists() && !dir.mkdirs()) throw new Exception("no storage");
                    File f = new File(dir, n);
                    try (FileOutputStream o = new FileOutputStream(f)) { o.write(data); }
                    uri = FileProvider.getUriForFile(MainActivity.this, "site.pcbgo.app.files", f);
                }
                final Uri saved = uri;
                final String type = mime;
                runOnUiThread(() -> new AlertDialog.Builder(MainActivity.this)
                        .setTitle("Saved")
                        .setMessage(n + "\n\nDownloads › PCBgo")
                        .setPositiveButton("Open", (d, w) -> open(saved, type, Intent.ACTION_VIEW))
                        .setNeutralButton("Share", (d, w) -> open(saved, type, Intent.ACTION_SEND))
                        .setNegativeButton("OK", null).show());
            } catch (Exception e) {
                toast("Could not save " + name + ": " + e.getMessage());
            }
        }

        /** a page the app made (chip datasheet, breadboard guide): shown full screen, with Print (also to PDF) and Save */
        @JavascriptInterface
        public void view(String name, String base64) { runOnUiThread(() -> showPage(name == null ? "page.html" : name, base64)); }

        @JavascriptInterface
        public String version() { return BuildConfigVersion.name(MainActivity.this); }
    }

    void showPage(String name, String base64) {
        final android.app.Dialog d = new android.app.Dialog(this, android.R.style.Theme_DeviceDefault_Light_NoActionBar);
        final WebView page = new WebView(this);
        page.getSettings().setBuiltInZoomControls(true); page.getSettings().setDisplayZoomControls(false);
        page.getSettings().setUseWideViewPort(true); page.getSettings().setLoadWithOverviewMode(true);
        final String title = name.replaceAll("\\.html$", "");
        String html; try { html = new String(Base64.decode(base64, Base64.DEFAULT), "UTF-8"); } catch (Exception e) { toast("Could not open the page: " + e.getMessage()); return; }
        // the page's own print button does nothing in a WebView: the buttons below print
        page.loadDataWithBaseURL("about:blank", html.replace("</head>", "<style>.print,.noprint{display:none!important}</style></head>"), "text/html", "utf-8", null);
        android.widget.LinearLayout col = new android.widget.LinearLayout(this), row = new android.widget.LinearLayout(this);
        col.setOrientation(android.widget.LinearLayout.VERTICAL); col.setBackgroundColor(Color.WHITE);
        String[] names = {"Print or PDF", "Save", "Close"};
        View.OnClickListener[] does = {
            v -> { android.print.PrintManager pm = (android.print.PrintManager) getSystemService(PRINT_SERVICE);
                   if (pm != null) pm.print(title, page.createPrintDocumentAdapter(title), new android.print.PrintAttributes.Builder().setMediaSize(android.print.PrintAttributes.MediaSize.ISO_A4).build()); },
            v -> new Bridge().save(name, "text/html", base64),
            v -> d.dismiss() };
        for (int k = 0; k < names.length; k++) {
            android.widget.Button b = new android.widget.Button(this); b.setText(names[k]); b.setAllCaps(false); b.setOnClickListener(does[k]);
            row.addView(b, new android.widget.LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        }
        col.addView(row); col.addView(page, new android.widget.LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        if (Build.VERSION.SDK_INT >= 30) col.setOnApplyWindowInsetsListener((v, in) -> {
            android.graphics.Insets b = in.getInsets(android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.displayCutout());
            v.setPadding(b.left, b.top, b.right, b.bottom); return android.view.WindowInsets.CONSUMED;
        });
        d.setContentView(col); d.setOnDismissListener(x -> page.destroy()); d.show();
    }

    void open(Uri u, String mime, String action) {
        Intent i = new Intent(action);
        if (action.equals(Intent.ACTION_SEND)) { i.setType(mime); i.putExtra(Intent.EXTRA_STREAM, u); }
        else i.setDataAndType(u, mime);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try { startActivity(Intent.createChooser(i, action.equals(Intent.ACTION_SEND) ? "Share" : "Open with")); }
        catch (ActivityNotFoundException e) { toast("No app can open this file type"); }
    }

    /**
     * The web app saves files with a temporary link (<a download="name" href="blob:…">.click()). A WebView ignores those,
     * so the page's click is caught here: the file is read in the page and handed to Bridge.save with its name.
     */
    static final String DOWNLOAD_HOOK =
        "(function(){if(window.__pcbgoHooked)return;window.__pcbgoHooked=true;" +
        "window.__pcbgoSave=function(href,name){fetch(href).then(function(r){return r.blob()}).then(function(b){" +
        "var fr=new FileReader();fr.onload=function(){var s=String(fr.result);PCBgoAndroid.save(name||'pcbgo-file',b.type||'',s.slice(s.indexOf(',')+1))};fr.readAsDataURL(b)})" +
        ".catch(function(e){alert('Could not save the file: '+e)})};" +
        "var click=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){" +
        "var h=this.href||'';if(this.hasAttribute('download')&&(h.indexOf('blob:')===0||h.indexOf('data:')===0)){window.__pcbgoSave(h,this.getAttribute('download'));return}" +
        "return click.apply(this,arguments)};" +
        "document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[download]');if(!a)return;var h=a.href||'';" +
        "if(h.indexOf('blob:')===0||h.indexOf('data:')===0){e.preventDefault();window.__pcbgoSave(h,a.getAttribute('download'))}},true);" +
        "document.documentElement.classList.add('pcbgo-android')})();";

    static final String OFFLINE =
        "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'>" +
        "<body style='font-family:sans-serif;background:#0f1216;color:#dfe5ec;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center'>" +
        "<div style='padding:24px'><div style='font-size:42px'>⚡</div><h2>No connection</h2>" +
        "<p style='color:#8b96a5'>PCBgo needs the internet to open (your projects are saved on this phone).</p>" +
        "<button onclick=\"location.href='" + HOME + "'\" style='font-size:16px;padding:10px 22px;border-radius:8px;border:0;background:#5b8cff;color:#fff'>Try again</button></div>";
}
