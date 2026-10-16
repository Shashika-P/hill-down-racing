# Shipping Hill Down Racing on Android — setup and testing

You have Flutter and Android Studio already. This gets the game onto a real
device, tells you how to measure whether it is actually fast, and lists the
specific things that go wrong.

---

## The one architectural decision, and why

**The game does not run inside a Flutter widget.** It runs in its own native
`GameActivity`, launched from Flutter over a MethodChannel.

Flutter's default Android embedding (Texture Layer Hybrid Composition)
redirects an embedded view's `draw()` into a `SurfaceTexture`, which Flutter's
raster thread then composites. Every WebView frame gets copied into a texture
and your effective rate becomes `min(WebView fps, Flutter fps)` — plus a
full-screen GPU copy every frame. Fine for a settings page. Not fine for a
game trying to hold 120.

So: Flutter owns the store, settings, account and anything else you want in
Dart. The game gets a clean Activity with nothing between the WebView and the
display. If you later decide you want no Flutter at all, delete `MainActivity`
and make `GameActivity` the launcher — nothing else changes.

---

## 1. Create the project

```bash
flutter create --org com.hilldown --platforms=android racing
cd racing
```

Then copy in, from this folder:

```
lib/main.dart                                    -> lib/main.dart
app/src/main/kotlin/com/hilldown/racing/*.kt     -> android/app/src/main/kotlin/com/hilldown/racing/
```

and the game itself:

```bash
mkdir -p android/app/src/main/assets/game
cp ../dist/index.html android/app/src/main/assets/game/index.html
```

That one file is the whole game — HTML, CSS, JS and three.js, ~800 KB, no
network required.

## 2. Gradle

`android/app/build.gradle.kts`:

```kotlin
android {
    compileSdk = 35
    defaultConfig {
        applicationId = "com.hilldown.racing"
        minSdk = 24          // WebGL2 + OffscreenCanvas era; ~99% of devices
        targetSdk = 35
    }
    buildFeatures { buildConfig = true }   // GameActivity reads BuildConfig.DEBUG
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.core:core-ktx:1.15.0")
}
```

## 3. Manifest

Inside `<application>` in `android/app/src/main/AndroidManifest.xml`:

```xml
<activity
    android:name=".GameActivity"
    android:exported="false"
    android:configChanges="orientation|screenSize|screenLayout|keyboardHidden|uiMode|density|smallestScreenSize"
    android:screenOrientation="portrait"
    android:hardwareAccelerated="true"
    android:theme="@style/Theme.Game" />
```

Notes on each of those:

- **`configChanges`** — without it, a rotation or a font-scale change destroys
  and recreates the Activity, which reloads the game and loses the run. With
  it, the WebView survives and the game's own resize handler deals with it.
- **`screenOrientation="portrait"`** — `screen.orientation.lock()` does not
  exist in Android WebView (Chromium sets `kDisableScreenOrientationLock`), so
  the lock has to be native. Use `sensorLandscape` instead if you want the
  side-view mode to get the wide framing; the game's camera adapts to either,
  it just shows more road ahead in landscape.
- **`hardwareAccelerated`** — on by default; listed so nobody "cleans it up"
  by setting it false.
- Do **not** add `android:appCategory="game"`. That is the hook Android 15's
  `GameManagerService` uses to cap game UIDs at 60 fps.

And a theme with no action bar, in `res/values/styles.xml`:

```xml
<style name="Theme.Game" parent="android:Theme.Material.NoActionBar.Fullscreen">
    <item name="android:windowBackground">@android:color/black</item>
</style>
```

## 4. Run it

```bash
flutter devices
flutter run --release -d <device-id>
```

**Always profile in `--release`.** Debug builds run Dart in JIT and disable
several Chromium optimisations; a debug frame rate tells you nothing.

---

## Testing: how to know whether it is actually fast

### The in-game readout

The game exposes `window.hdInfo()`, which returns what it is really doing:

```js
{ hz: 120,        // the refresh rate it MEASURED — not the one it asked for
  dpr: 1.72,      // the pixel ratio it settled on
  scale: 1.0,     // adaptive resolution: 1.0 means it has not had to back off
  level: 2,       // 2 = bloom + shadows, 1 = shadows, 0 = no post chain at all
  calls: 74,      // draw calls this frame
  tris: 210000 }
```

Read it over `chrome://inspect`, or from Kotlin:

```kotlin
web.evaluateJavascript("JSON.stringify(window.hdInfo())") { Log.i("HD", it) }
```

**What good looks like:** `hz` matches the panel, `scale` stays at 1.0, `level`
stays at 2, `calls` under about 100. If `scale` has dropped to 0.6 the device
could not hold the frame budget and the game quietly reduced resolution — which
is working as designed, but tells you that device is your floor.

### Remote DevTools

`WebView.setWebContentsDebuggingEnabled(true)` is already wired for debug
builds. On your desktop open `chrome://inspect#devices`, click **inspect** on
the WebView, and you get the full Performance panel — flame chart, long tasks,
GC pauses — running against the phone.

### Ground truth on frame pacing

DevTools measures the page. This measures what the display actually presented:

```bash
adb shell dumpsys SurfaceFlinger --latency SurfaceView    # per-frame timestamps
adb shell dumpsys display | grep -i "mode\|refresh"       # the mode in use
```

If `hdInfo().hz` says 120 but `dumpsys display` says the panel is in a 60 Hz
mode, the refresh-rate request did not take — see the checklist below.

### Checking the 120 Hz path specifically

1. Settings → Display → make sure the phone is on its high refresh rate mode
   (Samsung calls it "Adaptive", Pixel "Smooth Display"). A user-set 60 Hz is
   final; nothing app-side overrides it.
2. Launch, and read `hdInfo().hz`.
3. If it reports 60 on a 120 Hz panel: check `dumpsys display`, confirm
   `preferredDisplayModeId` is being set (log it in `requestHighRefresh`), and
   make sure you did not add `appCategory="game"`.
4. Battery saver forces 60 on most devices. Turn it off before you measure.

### Verifying the physics is rate-independent

This is worth doing once on real hardware, because it is the class of bug that
only appears on a device you do not own:

```js
// in the DevTools console, on a 120 Hz device and then a 60 Hz one
window.__hd.resetRun();
const S = window.__hd.S; S.mode='flat'; S.z=400; S.M=300; S.immune=999;
for (let i=0;i<240;i++) window.__hd.update(1/120);
console.log(S.z, S.x, S.M);
```

The three numbers must match between devices. They will, because the
simulation runs on a fixed 1/120 s step regardless of the display — but if you
ever change the loop, this is the check that catches it.

### The automated suite

Runs on your desktop, not the phone, and covers the logic:

```bash
npm test                 # 44 checks across all three routes
QUICK=1 npm test         # the fast subset
```

---

## Device matrix worth testing

| Device class | What it tells you |
|---|---|
| A 120 Hz flagship (Pixel 8/9 Pro, Galaxy S23+) | Whether the high-refresh path works at all |
| A 60 Hz mid-ranger (Galaxy A-series, Redmi Note) | Your real audience. Watch `scale` and `level` |
| Anything on Android 10–11 | Old WebView versions, oldest GPU drivers |
| A tablet | The aspect-ratio branches in the camera |

Also test with **battery saver on** and **after 15 minutes of play** — thermal
throttling is the failure mode nobody catches in a 2-minute session, and the
adaptive quality system is specifically there to survive it.

---

## Things that will bite you

**Never call `setLayerType(View.LAYER_TYPE_SOFTWARE, null)` on the WebView.**
It appears in every "transparent WebView" snippet on the internet and it drops
the whole view to CPU rasterisation. This is the most common cause of "WebGL is
slow in a WebView".

**Chromium command-line flags cannot be shipped.** WebView only reads
`/data/local/tmp/webview-command-line` on `userdebug`/`eng` builds. Fine for
your own benchmarking, useless for users — so never design around a flag.

**Web Audio still needs a real tap.** `mediaPlaybackRequiresUserGesture = false`
covers `<audio>`/`<video>`, but an `AudioContext` starts suspended regardless.
The game's title screen is the unlock — do not "helpfully" skip it.

**These web APIs are disabled in WebView** and will silently do nothing:
Notifications, Push, the File System API, Web Speech, MediaSession, and
`navigator.wakeLock` (hence `FLAG_KEEP_SCREEN_ON` in the Activity). The
Permissions API is not implemented either, so code that queries permission
state misbehaves rather than failing loudly.

**Android System WebView version skew.** It updates through Play, but OEM-locked
and offline devices lag badly. Worth gating at launch:

```kotlin
val v = WebViewCompat.getCurrentWebViewPackage(this)?.versionName
```

**Do not use `file:///android_asset/`.** It is an opaque origin. The
`WebViewAssetLoader` setup in `GameActivity` gives you a real https origin, and
everything behaves normally.

---

## If you would rather not have Flutter in the picture

A **Trusted Web Activity** is faster still — it runs in the user's actual
Chrome rather than the System WebView, so you get every web API and the best
refresh-rate behaviour. The trade is that you must host the game on HTTPS with
Digital Asset Links, and you get no JS↔native bridge. `bubblewrap init` from
your manifest URL builds it. Worth benchmarking against this build if the game
ends up hosted anyway.

---

## Rough performance budget

| | 60 Hz | 120 Hz |
|---|---|---|
| Frame budget | 16.7 ms | 8.3 ms |
| Where the game backs off resolution | > 20.8 ms | > 10.4 ms |
| Where it starts dropping effects | resolution already at its floor | same |
| Draw calls | < 100 | < 100 |

The adaptive system reduces resolution *before* it drops effects, on purpose: a
12% resolution drop is nearly invisible in motion, while losing shadows is not.
