package site.pcbgo.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.ArrayAdapter;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Bluetooth Low Energy for the Live data page (firmwarepilot/web/live.html). A WebView has no Web Bluetooth, so the
 * page calls window.PCBgoBLE and gets its answers as events: window.__ble({ev: ...}) in the page and in its frames.
 *   request(json)             {services: [uuid], names: [prefix], all}  -> picked {id, name} | cancel | error {msg}
 *   connect(id)               -> connected {services: [uuid], mtu} | disconnected {status}
 *   subscribe(service, chr)   -> subscribed {chr, ok}; then notify {chr, data (base64)} for every notification
 *   write(service, chr, base64, noResponse)  -> written {chr, ok}
 *   disconnect()              -> disconnected
 * One board at a time. The page sends one command and waits for its answer before the next.
 */
@SuppressLint("MissingPermission")
class BleBridge {
    static final int PERMISSION = 77;
    static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    final MainActivity act;
    final WebView web;
    final Handler ui = new Handler(Looper.getMainLooper());
    BluetoothAdapter adapter;
    BluetoothLeScanner scanner;
    BluetoothGatt gatt;
    AlertDialog chooser;
    String pendingRequest;
    boolean discovering;
    int mtu = 23;
    final List<JSONObject> queue = new ArrayList<>();
    boolean flushing;

    BleBridge(MainActivity a, WebView w) { act = a; web = w; }

    // ---- events to the page (batched: a fast data stream is many notifications a second) ----
    void emit(String ev, Object... kv) {
        try {
            JSONObject o = new JSONObject();
            o.put("ev", ev);
            for (int i = 0; i + 1 < kv.length; i += 2) o.put((String) kv[i], kv[i + 1]);
            synchronized (queue) {
                queue.add(o);
                if (flushing) return;
                flushing = true;
            }
            ui.postDelayed(this::flush, 15);
        } catch (Exception ignored) { }
    }

    void flush() {
        JSONArray a = new JSONArray();
        synchronized (queue) { for (JSONObject o : queue) a.put(o); queue.clear(); flushing = false; }
        if (a.length() == 0) return;
        web.evaluateJavascript("(function(q){function d(w){try{if(w.__ble)for(var i=0;i<q.length;i++)w.__ble(q[i])}catch(e){}}" +
                "d(window);var f=document.querySelectorAll('iframe');for(var k=0;k<f.length;k++){try{d(f[k].contentWindow)}catch(e){}}})(" + a + ")", null);
    }

    // ---- permissions ----
    String[] permissions() {
        return Build.VERSION.SDK_INT >= 31 ? new String[]{Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT}
                : new String[]{Manifest.permission.ACCESS_FINE_LOCATION};
    }

    boolean granted() {
        for (String p : permissions()) if (act.checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) return false;
        return true;
    }

    /** from MainActivity.onRequestPermissionsResult */
    void onPermission() {
        String r = pendingRequest;
        pendingRequest = null;
        if (r == null) return;
        if (granted()) scan(r);
        else emit("error", "msg", Build.VERSION.SDK_INT >= 31 ? "PCBgo needs the Nearby devices permission to find the board."
                : "PCBgo needs the Location permission to find Bluetooth boards (Android asks for it on this version).");
    }

    boolean ready() {
        if (adapter == null) {
            BluetoothManager m = (BluetoothManager) act.getSystemService(Context.BLUETOOTH_SERVICE);
            adapter = m == null ? null : m.getAdapter();
        }
        if (adapter == null) { emit("error", "msg", "This phone has no Bluetooth."); return false; }
        if (!adapter.isEnabled()) { emit("error", "msg", "Bluetooth is off. Turn it on and try again."); return false; }
        return true;
    }

    // ---- called from the page (on a WebView thread: everything moves to the main thread) ----
    @JavascriptInterface
    public boolean available() { return act.getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE); }

    @JavascriptInterface
    public void request(final String opts) {
        ui.post(() -> {
            if (!granted()) { pendingRequest = opts; act.requestPermissions(permissions(), PERMISSION); return; }
            scan(opts);
        });
    }

    @JavascriptInterface
    public void connect(final String id) {
        ui.post(() -> {
            if (!ready()) return;
            closeGatt();
            try {
                BluetoothDevice d = adapter.getRemoteDevice(id);
                discovering = false;
                mtu = 23;
                gatt = d.connectGatt(act, false, callback, BluetoothDevice.TRANSPORT_LE);
                if (gatt == null) emit("error", "msg", "Could not connect.");
            } catch (Exception e) { emit("error", "msg", "Could not connect: " + e.getMessage()); }
        });
    }

    @JavascriptInterface
    public void subscribe(final String service, final String chr) {
        ui.post(() -> {
            BluetoothGattCharacteristic c = find(service, chr);
            if (c == null) { emit("subscribed", "chr", chr, "ok", false, "msg", "The board does not offer this data."); return; }
            BluetoothGattDescriptor d = c.getDescriptor(CCCD);
            if (!gatt.setCharacteristicNotification(c, true) || d == null) { emit("subscribed", "chr", chr, "ok", false, "msg", "Notifications are not available."); return; }
            boolean indicate = (c.getProperties() & BluetoothGattCharacteristic.PROPERTY_NOTIFY) == 0;
            writeDescriptor(d, indicate ? BluetoothGattDescriptor.ENABLE_INDICATION_VALUE : BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE, chr, 0);
        });
    }

    @SuppressWarnings("deprecation")
    void writeDescriptor(BluetoothGattDescriptor d, byte[] value, String chr, int attempt) {
        if (gatt == null) { emit("subscribed", "chr", chr, "ok", false); return; }
        d.setValue(value);
        if (gatt.writeDescriptor(d)) return;                       // answer: onDescriptorWrite
        if (attempt < 8) ui.postDelayed(() -> writeDescriptor(d, value, chr, attempt + 1), 40);      // the link was busy
        else emit("subscribed", "chr", chr, "ok", false);
    }

    @JavascriptInterface
    public void write(final String service, final String chr, final String base64, final boolean noResponse) {
        ui.post(() -> {
            BluetoothGattCharacteristic c = find(service, chr);
            if (c == null) { emit("written", "chr", chr, "ok", false, "msg", "Not connected."); return; }
            byte[] data;
            try { data = Base64.decode(base64, Base64.DEFAULT); } catch (Exception e) { emit("written", "chr", chr, "ok", false); return; }
            boolean nr = noResponse && (c.getProperties() & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0;
            if (data.length > mtu - 3 && nr) { emit("written", "chr", chr, "ok", false, "msg", "The data is too long for this link (size " + (mtu - 3) + ")."); return; }
            writeChr(c, data, nr, chr, 0);
        });
    }

    @SuppressWarnings("deprecation")
    void writeChr(BluetoothGattCharacteristic c, byte[] data, boolean nr, String chr, int attempt) {
        if (gatt == null) { emit("written", "chr", chr, "ok", false, "msg", "Not connected."); return; }
        c.setWriteType(nr ? BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE : BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
        c.setValue(data);
        if (gatt.writeCharacteristic(c)) return;                   // answer: onCharacteristicWrite
        if (attempt < 12) ui.postDelayed(() -> writeChr(c, data, nr, chr, attempt + 1), 25);
        else emit("written", "chr", chr, "ok", false, "msg", "The link is busy.");
    }

    @JavascriptInterface
    public void disconnect() { ui.post(() -> { if (gatt != null) gatt.disconnect(); }); }

    BluetoothGattCharacteristic find(String service, String chr) {
        try {
            if (gatt == null) return null;
            BluetoothGattService s = gatt.getService(UUID.fromString(service));
            return s == null ? null : s.getCharacteristic(UUID.fromString(chr));
        } catch (Exception e) { return null; }
    }

    void closeGatt() {
        if (gatt != null) { try { gatt.disconnect(); gatt.close(); } catch (Exception ignored) { } gatt = null; }
    }

    /** the app is closing */
    void destroy() { stopScan(); closeGatt(); }

    // ---- the device chooser ----
    final List<BluetoothDevice> found = new ArrayList<>();
    ArrayAdapter<String> names;
    final List<UUID> wantServices = new ArrayList<>();
    final List<String> wantNames = new ArrayList<>();
    boolean wantAll;

    final ScanCallback scanCallback = new ScanCallback() {
        @Override
        public void onScanResult(int type, ScanResult r) {
            BluetoothDevice d = r.getDevice();
            String name = r.getScanRecord() != null && r.getScanRecord().getDeviceName() != null ? r.getScanRecord().getDeviceName() : d.getName();
            boolean match = wantAll;
            if (!match && r.getScanRecord() != null && r.getScanRecord().getServiceUuids() != null)
                for (ParcelUuid u : r.getScanRecord().getServiceUuids()) if (wantServices.contains(u.getUuid())) match = true;
            if (!match && name != null) for (String p : wantNames) if (name.startsWith(p)) match = true;
            if (!match) return;
            for (int i = 0; i < found.size(); i++) {
                if (found.get(i).getAddress().equals(d.getAddress())) {          // the name can arrive in a later packet
                    if (name != null && names.getItem(i) != null && names.getItem(i).startsWith("(no name)")) { names.remove(names.getItem(i)); names.insert(name + "\n" + d.getAddress(), i); }
                    return;
                }
            }
            found.add(d);
            names.add((name == null ? "(no name)" : name) + "\n" + d.getAddress());
        }

        @Override
        public void onScanFailed(int code) { emit("error", "msg", "The search for boards failed (code " + code + ")."); if (chooser != null) chooser.dismiss(); }
    };

    void scan(String opts) {
        if (!ready()) return;
        wantServices.clear(); wantNames.clear(); wantAll = false;
        try {
            JSONObject o = new JSONObject(opts);
            wantAll = o.optBoolean("all");
            JSONArray s = o.optJSONArray("services"), n = o.optJSONArray("names");
            for (int i = 0; s != null && i < s.length(); i++) wantServices.add(UUID.fromString(s.getString(i)));
            for (int i = 0; n != null && i < n.length(); i++) wantNames.add(n.getString(i));
        } catch (Exception e) { emit("error", "msg", "Bad request."); return; }
        scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) { emit("error", "msg", "Bluetooth is off. Turn it on and try again."); return; }
        stopScan();
        found.clear();
        names = new ArrayAdapter<>(act, android.R.layout.simple_list_item_1, new ArrayList<String>());
        final boolean[] picked = {false};
        chooser = new AlertDialog.Builder(act)
                .setTitle(wantAll ? "Bluetooth devices near you" : "Boards near you")
                .setAdapter(names, (d, which) -> {
                    picked[0] = true;
                    BluetoothDevice dev = found.get(which);
                    String label = names.getItem(which);
                    emit("picked", "id", dev.getAddress(), "name", label == null ? "board" : label.split("\n")[0]);
                })
                .setNegativeButton("Cancel", null)
                .setOnDismissListener(d -> { stopScan(); chooser = null; if (!picked[0]) emit("cancel"); })
                .create();
        chooser.show();
        try {
            scanner.startScan(null, new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), scanCallback);
        } catch (Exception e) { chooser.dismiss(); emit("error", "msg", "Could not search for boards: " + e.getMessage()); }
    }

    void stopScan() {
        try { if (scanner != null && adapter != null && adapter.isEnabled()) scanner.stopScan(scanCallback); } catch (Exception ignored) { }
    }

    // ---- the link ----
    final BluetoothGattCallback callback = new BluetoothGattCallback() {
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int state) {
            if (state == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                // a larger packet size first (data pieces of a firmware update), then the list of services
                if (!g.requestMtu(247)) discover(g);
                else ui.postDelayed(() -> discover(g), 2500);       // some phones never answer the packet-size request
            } else if (state == BluetoothProfile.STATE_DISCONNECTED) {
                try { g.close(); } catch (Exception ignored) { }
                ui.post(() -> { if (gatt == g) gatt = null; });
                emit("disconnected", "status", status);
            }
        }

        @Override
        public void onMtuChanged(BluetoothGatt g, int m, int status) {
            if (status == BluetoothGatt.GATT_SUCCESS) mtu = m;
            discover(g);
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            if (status != BluetoothGatt.GATT_SUCCESS) { emit("error", "msg", "Could not read the board's services."); return; }
            JSONArray a = new JSONArray();
            for (BluetoothGattService s : g.getServices()) a.put(s.getUuid().toString().toLowerCase());
            emit("connected", "services", a, "mtu", mtu);
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            emit("subscribed", "chr", d.getCharacteristic().getUuid().toString().toLowerCase(), "ok", status == BluetoothGatt.GATT_SUCCESS);
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            emit("written", "chr", c.getUuid().toString().toLowerCase(), "ok", status == BluetoothGatt.GATT_SUCCESS);
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {     // Android 12 and older
            if (Build.VERSION.SDK_INT < 33) changed(c, c.getValue());
        }

        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {   // Android 13 and newer
            changed(c, value);
        }
    };

    synchronized void discover(BluetoothGatt g) {
        if (discovering || gatt != g) return;
        discovering = true;
        if (!g.discoverServices()) emit("error", "msg", "Could not read the board's services.");
    }

    void changed(BluetoothGattCharacteristic c, byte[] value) {
        if (value != null) emit("notify", "chr", c.getUuid().toString().toLowerCase(), "data", Base64.encodeToString(value, Base64.NO_WRAP));
    }
}
