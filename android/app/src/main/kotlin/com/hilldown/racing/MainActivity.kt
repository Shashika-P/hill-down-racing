package com.hilldown.racing

import android.content.Intent
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/**
 * The Flutter half. It owns the store page, settings, account, anything you
 * want to build in Dart — and hands off to GameActivity when the player
 * actually wants to drive.
 */
class MainActivity : FlutterActivity() {
    private val channel = "hilldown/game"

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, channel)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "launchGame" -> {
                        startActivity(Intent(this, GameActivity::class.java))
                        result.success(true)
                    }
                    else -> result.notImplemented()
                }
            }
    }
}
