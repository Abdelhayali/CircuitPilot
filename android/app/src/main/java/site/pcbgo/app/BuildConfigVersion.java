package site.pcbgo.app;

import android.content.Context;

/** The app's version name (from the APK), for the user agent and the page. */
final class BuildConfigVersion {
    static String name(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; }
        catch (Exception e) { return "dev"; }
    }
}
