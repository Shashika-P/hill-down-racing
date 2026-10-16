import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

void main() => runApp(const HillDownApp());

const _channel = MethodChannel('hilldown/game');

/// Flutter owns the shell: title art, store, settings, account, anything you
/// want in Dart. The game itself runs in its own native Activity — see the
/// comment at the top of GameActivity.kt for why it is not a platform view.
class HillDownApp extends StatelessWidget {
  const HillDownApp({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Hill Down Racing',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(
          brightness: Brightness.dark,
          scaffoldBackgroundColor: const Color(0xFF0C1114),
          colorScheme: const ColorScheme.dark(
            primary: Color(0xFFF5C445),
            secondary: Color(0xFF2FD3E2),
            surface: Color(0xFF0C1114),
          ),
        ),
        home: const HomeScreen(),
      );
}

class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key});

  Future<void> _play() async {
    try {
      await _channel.invokeMethod('launchGame');
    } on PlatformException catch (e) {
      debugPrint('launchGame failed: ${e.message}');
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        body: Center(
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              const Text('HILL DOWN',
                  style: TextStyle(
                      fontSize: 44,
                      fontWeight: FontWeight.w900,
                      letterSpacing: -1,
                      color: Color(0xFFF2F6F4))),
              const Text('RACING',
                  style: TextStyle(
                      fontSize: 26,
                      fontWeight: FontWeight.w900,
                      letterSpacing: 12,
                      color: Color(0xFFF5C445))),
              const SizedBox(height: 34),
              FilledButton(
                onPressed: _play,
                style: FilledButton.styleFrom(
                  backgroundColor: const Color(0xFFF5C445),
                  foregroundColor: const Color(0xFF17130A),
                  padding: const EdgeInsets.symmetric(horizontal: 52, vertical: 18),
                ),
                child: const Text('PLAY',
                    style: TextStyle(
                        fontSize: 18, fontWeight: FontWeight.w900, letterSpacing: 4)),
              ),
            ],
          ),
        ),
      );
}
