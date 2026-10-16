package com.hilldown.racing

import android.annotation.SuppressLint
import android.app.Activity
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Bundle
import android.view.Display
import android.view.View
import android.view.WindowManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader

/**
 * A plain, full-screen WebView Activity — deliberately NOT a Flutter platform
 * view.
 *
 * Flutter's default Android embedding (Texture Layer Hybrid Composition)
 * redirects an embedded View's draw() into a SurfaceTexture, which Flutter's
 * raster thread then composites. That means every WebView frame is copied into
 * a texture and your effective frame rate becomes min(WebView fps, Flutter fps)
 * — plus a full-screen GPU copy per frame. For a menu that is irrelevant. For a
 * game trying to hold 120 fps it is the whole budget.
 *
 * So Flutter owns everything outside the game, and the game gets its own
 * Activity with nothing between the WebView and the display.
 */
class GameActivity : Activity() {

    private lateinit var web: WebView
    private var displayListener: DisplayManager.DisplayListener? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Serve assets over a real https:// origin instead of file:///android_asset.
        // file:// is an opaque origin, where ES modules, fetch, Workers,
        // OffscreenCanvas, IndexedDB and the Cache API all misbehave in ways
        // that are maddening to debug. This also leaves room to add COOP/COEP
        // later if you ever want SharedArrayBuffer for a WASM physics thread.
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        web = WebView(this).apply {
            setBackgroundColor(0xFF0C1114.toInt())
            // NOTE: never pair a background colour with
            // setLayerType(LAYER_TYPE_SOFTWARE, null). That combination is
            // copy-pasted all over the internet and it drops the entire WebView
            // to CPU rasterisation — the single most common cause of "WebGL is
            // slow in a WebView".
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true          // the game saves to localStorage
                // WebView blocks audio without a gesture by default. This covers
                // <audio>/<video>; the Web Audio AudioContext still needs a real
                // tap to resume(), which the game's title screen provides.
                mediaPlaybackRequiresUserGesture = false
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
                textZoom = 100                    // ignore the system font scale
                cacheMode = android.webkit.WebSettings.LOAD_DEFAULT
            }
            isScrollbarFadingEnabled = true
            overScrollMode = View.OVER_SCROLL_NEVER
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView, request: WebResourceRequest
                ): WebResourceResponse? = loader.shouldInterceptRequest(request.url)
            }
        }
        setContentView(web)

        if (BuildConfig.DEBUG) {
            // then: chrome://inspect#devices on your desktop gives you the full
            // DevTools Performance panel against the on-device WebView
            WebView.setWebContentsDebuggingEnabled(true)
        }

        goImmersive()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        // Back should pause the game, not close the app or navigate the WebView.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("window.hdBack && window.hdBack()") { result ->
                    // the game returns false only from its own title screen,
                    // which is the one place where Back should mean "leave"
                    if (result == "false") finish()
                }
            }
        })

        web.loadUrl("https://appassets.androidplatform.net/assets/game/index.html")
    }

    /**
     * Ask the window for the fastest mode at the CURRENT resolution.
     *
     * requestAnimationFrame follows the window's refresh rate, and nothing in
     * JavaScript can raise it — there is no web API for this. Six separate
     * gates can still keep you at 60 (the user's display setting, SurfaceFlinger
     * dropping the mode when content looks static, Android 15's per-app game
     * frame-rate override, thermal throttling), so the game measures the rate it
     * actually gets rather than assuming this worked.
     *
     * Filtering to the same physical resolution matters: switching resolution
     * as well as rate causes a visible black flash.
     */
    private fun requestHighRefresh() {
        val d: Display = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) display ?: return
                         else @Suppress("DEPRECATION") windowManager.defaultDisplay
        val cur = d.mode
        val best = d.supportedModes
            .filter { it.physicalWidth == cur.physicalWidth && it.physicalHeight == cur.physicalHeight }
            .maxByOrNull { it.refreshRate } ?: return

        window.attributes = window.attributes.also { lp ->
            lp.preferredDisplayModeId = best.modeId
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                // an explicit frame-rate vote also opts us out of the Android 15
                // game default-frame-rate cap, which only applies to apps that
                // never asked for a rate
                lp.preferredRefreshRate = best.refreshRate
            }
        }
        // Android 15+ adaptive refresh rate: vote the view itself high
        if (Build.VERSION.SDK_INT >= 35) {
            web.requestedFrameRate = View.REQUESTED_FRAME_RATE_CATEGORY_HIGH
        }
    }

    private fun goImmersive() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
        web.resumeTimers()
        goImmersive()
        requestHighRefresh()

        // the panel can change mode under us — thermal, battery saver, or the
        // user changing the setting while we are backgrounded
        if (displayListener == null) {
            val dm = getSystemService(DISPLAY_SERVICE) as DisplayManager
            displayListener = object : DisplayManager.DisplayListener {
                override fun onDisplayAdded(id: Int) {}
                override fun onDisplayRemoved(id: Int) {}
                override fun onDisplayChanged(id: Int) { requestHighRefresh() }
            }
            dm.registerDisplayListener(displayListener, null)
        }
    }

    override fun onPause() {
        // pause the game AND stop its timers. A requestAnimationFrame loop left
        // running in the background is the fastest route to one-star reviews
        // about battery.
        web.evaluateJavascript("window.hdPause && window.hdPause()", null)
        web.onPause()
        web.pauseTimers()
        super.onPause()
    }

    override fun onDestroy() {
        displayListener?.let {
            (getSystemService(DISPLAY_SERVICE) as DisplayManager).unregisterDisplayListener(it)
        }
        web.destroy()
        super.onDestroy()
    }
}
