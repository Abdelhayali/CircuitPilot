// Announcement banner at the top of the app (website and Windows app): PCBgo for Android is in beta.
// Not shown inside the Android app itself, and gone for good once closed (per browser).
(() => {
  const KEY = 'cp-announce-android-beta';
  const APK = 'https://github.com/Abdelhayali/CircuitPilot/releases/latest/download/PCBgo-Android.apk';
  const PAGE = 'https://github.com/Abdelhayali/CircuitPilot/releases/latest';
  const inApp = /PCBgoAndroid/.test(navigator.userAgent) || document.documentElement.classList.contains('pcbgo-android');
  let seen = null; try { seen = localStorage.getItem(KEY); } catch (e) { }
  if (inApp || seen) return;
  const android = /Android/i.test(navigator.userAgent);
  function show() {
    if (document.getElementById('annBar')) return;
    const b = document.createElement('div');
    b.id = 'annBar';
    b.setAttribute('role', 'status');
    b.style.cssText = 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:7px 14px;font-size:13px;background:linear-gradient(90deg,var(--accent),var(--accent2));color:#fff;position:relative;z-index:50';
    b.innerHTML = `<b>📱 PCBgo for Android — beta</b><span style="opacity:.92">Design schematics and PCBs on your phone or tablet (Android 8+). Exports save to Downloads.</span>
      <span style="flex:1"></span>
      <a href="${APK}" style="color:#fff;font-weight:600;background:#ffffff26;border:1px solid #ffffff66;border-radius:6px;padding:3px 10px;text-decoration:none" rel="noopener">⤓ Download the APK</a>
      <a href="#" data-how style="color:#fff;text-decoration:underline">How to install</a>
      <button aria-label="Close" title="Close" style="background:none;border:0;color:#fff;font-size:16px;cursor:pointer;padding:0 4px">✕</button>`;
    b.querySelector('button').onclick = () => { b.remove(); try { localStorage.setItem(KEY, '1'); } catch (e) { } };
    b.querySelector('[data-how]').onclick = e => {
      e.preventDefault();
      alert('Install PCBgo on Android (beta):\n\n1. On the phone, open the APK link (or copy PCBgo-Android.apk to the phone).\n2. Open the downloaded file. Android asks to allow "Install unknown apps" for your browser / file manager: allow it once.\n3. Tap Install, then open PCBgo.\n\nIt is the same CircuitPilot app: your projects stay on the phone, exports go to Downloads › PCBgo. Updates: install the newer APK over the old one.\n\nIt is a beta: please report problems with 💬 Feedback.\n\nAll releases: ' + PAGE);
    };
    document.body.insertBefore(b, document.body.firstChild);
    if (android) b.querySelector('a').style.background = '#ffffff40';
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show); else show();
})();
