import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import 'pairing.dart';

void main() => runApp(const PhoneTalkie());

class PhoneTalkie extends StatelessWidget {
  const PhoneTalkie({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Phone Talkie',
    theme: ThemeData(colorSchemeSeed: const Color(0xff007e65)),
    darkTheme: ThemeData(
      brightness: Brightness.dark,
      colorSchemeSeed: const Color(0xff62d9b5),
    ),
    home: const PairingScreen(),
  );
}

class PairingScreen extends StatefulWidget {
  const PairingScreen({super.key});

  @override
  State<PairingScreen> createState() => _PairingScreenState();
}

class _PairingScreenState extends State<PairingScreen> {
  PairingSession? _session;
  PairingPhase _phase = PairingPhase.ended;
  bool _scanning = false;
  String? _code;
  String _message = 'Create an invitation in Chrome, then scan its QR code.';
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(
      onPause: () {
        if (_session?.audioActive == true) _session?.end();
      },
    );
  }

  Future<void> _scan() async {
    if (_scanning) return;
    const configured = String.fromEnvironment(
      'SIGNAL_URL',
      defaultValue: kDebugMode ? 'ws://127.0.0.1:8787/v1/signal' : '',
    );
    final Uri endpoint;
    try {
      endpoint = signalEndpoint(configured, debug: kDebugMode);
    } on FormatException {
      setState(
        () => _message = 'This build needs a configured signalling server.',
      );
      return;
    }
    setState(() => _scanning = true);
    final invitation = await Navigator.of(context).push<Invitation>(
      MaterialPageRoute(builder: (_) => const _ScannerScreen()),
    );
    if (!mounted) return;
    setState(() => _scanning = false);
    if (invitation == null) return;
    setState(() {
      _phase = PairingPhase.connecting;
      _message = 'Connecting to Chrome…';
    });
    final session = PairingSession(endpoint, invitation.room, (
      phase,
      message,
      code,
    ) {
      if (!mounted) return;
      setState(() {
        _phase = phase;
        _message = message;
        if (code != null ||
            phase == PairingPhase.ended ||
            phase == PairingPhase.paired) {
          _code = code;
        }
      });
    });
    _session = session;
    unawaited(session.connect(invitation.ticket));
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _session?.finish('', notify: false);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Phone Talkie')),
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 480),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Pair with Chrome',
                  style: Theme.of(context).textTheme.headlineMedium,
                ),
                const SizedBox(height: 16),
                Semantics(liveRegion: true, child: Text(_message)),
                if (_code case final code?) ...[
                  const SizedBox(height: 20),
                  Semantics(
                    label: 'Pairing code ${code.split('').join(' ')}',
                    excludeSemantics: true,
                    child: Text(
                      code,
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.displayMedium
                          ?.copyWith(letterSpacing: 5),
                    ),
                  ),
                ],
                const SizedBox(height: 24),
                if (_phase == PairingPhase.ended)
                  FilledButton.icon(
                    onPressed: _scanning ? null : _scan,
                    icon: const Icon(Icons.qr_code_scanner),
                    label: const Text('Scan QR code'),
                  ),
                if (_phase == PairingPhase.compare)
                  FilledButton(
                    onPressed: _session?.confirm,
                    child: const Text('Codes match'),
                  ),
                if (_phase == PairingPhase.compare ||
                    _phase == PairingPhase.waiting)
                  OutlinedButton(
                    onPressed: _session?.reject,
                    child: const Text('Codes differ'),
                  ),
                if (_phase != PairingPhase.ended)
                  if (_phase == PairingPhase.paired &&
                      _session?.canStartAudio == true)
                    FilledButton.icon(
                      onPressed: _session?.startAudio,
                      icon: const Icon(Icons.mic),
                      label: const Text('Start'),
                    ),
                if (_phase != PairingPhase.ended)
                  TextButton(
                    onPressed: _session?.end,
                    child: const Text('End pairing'),
                  ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}

class _ScannerScreen extends StatefulWidget {
  const _ScannerScreen();

  @override
  State<_ScannerScreen> createState() => _ScannerScreenState();
}

class _ScannerScreenState extends State<_ScannerScreen> {
  final _controller = MobileScannerController(formats: [BarcodeFormat.qrCode]);
  bool _accepted = false;
  String _hint = 'Point the camera at the QR code in Chrome.';

  void _detect(BarcodeCapture capture) {
    if (_accepted || !mounted) return;
    for (final barcode in capture.barcodes) {
      final text = barcode.rawValue;
      if (text == null) continue;
      try {
        final invitation = Invitation.parse(text);
        _accepted = true;
        unawaited(_complete(invitation));
        return;
      } on FormatException {
        const hint = 'Use a current pairing QR code from Chrome.';
        if (_hint != hint) setState(() => _hint = hint);
      }
    }
  }

  Future<void> _complete(Invitation invitation) async {
    try {
      await _controller.stop();
    } finally {
      if (mounted && ModalRoute.of(context)?.isCurrent == true) {
        Navigator.of(context).pop(invitation);
      }
    }
  }

  @override
  void dispose() {
    unawaited(_controller.dispose());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Scan invitation')),
    body: SafeArea(
      child: Column(
        children: [
          Expanded(
            child: MobileScanner(
              controller: _controller,
              onDetect: _detect,
              errorBuilder: (context, error) => const Center(
                child: Padding(
                  padding: EdgeInsets.all(24),
                  child: Text(
                    'Camera unavailable. Check the camera permission in Android Settings, then try again.',
                  ),
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(16),
            child: Semantics(liveRegion: true, child: Text(_hint)),
          ),
        ],
      ),
    ),
  );
}
