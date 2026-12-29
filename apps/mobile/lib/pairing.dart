import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_webrtc/flutter_webrtc.dart';

enum PairingPhase { connecting, compare, waiting, paired, ended }

final class Invitation {
  static final roomPattern = RegExp(r'^[A-Za-z0-9_-]{1,128}$');
  static final ticketPattern = RegExp(r'^[A-Za-z0-9_-]{22,128}$');
  final String room;
  final String ticket;
  final int expires;

  const Invitation._(this.room, this.ticket, this.expires);

  static Invitation parse(String text, {DateTime? now}) {
    if (text.length > 1024 || utf8.encode(text).length > 1024) {
      throw const FormatException('Invitation is too large.');
    }
    final value = jsonDecode(text);
    if (value is! Map<String, dynamic> ||
        value.length != 4 ||
        value['v'] is! int ||
        value['v'] != 1) {
      throw const FormatException('Invalid invitation.');
    }
    final room = value['room'];
    final ticket = value['ticket'];
    final expires = value['exp'];
    if (room is! String ||
        !roomPattern.hasMatch(room) ||
        ticket is! String ||
        !ticketPattern.hasMatch(ticket) ||
        expires is! int ||
        expires < 1 ||
        expires > 9007199254740991) {
      throw const FormatException('Invalid invitation.');
    }
    if (expires * 1000 <= (now ?? DateTime.now()).millisecondsSinceEpoch) {
      throw const FormatException('Invitation expired.');
    }
    return Invitation._(room, ticket, expires);
  }
}

Uri signalEndpoint(String value, {required bool debug}) {
  final uri = Uri.parse(value);
  final local = uri.host == '127.0.0.1' || uri.host == 'localhost';
  if (!uri.hasAuthority ||
      uri.host.isEmpty ||
      uri.authority.contains('@') ||
      uri.path != '/v1/signal' ||
      uri.hasQuery ||
      uri.hasFragment ||
      (uri.scheme != 'wss' && !(debug && local && uri.scheme == 'ws'))) {
    throw const FormatException('Invalid signalling endpoint.');
  }
  return uri;
}

final class PairingSession {
  final Uri endpoint;
  final String room;
  final void Function(PairingPhase phase, String message, String? code)
  onChange;
  final HttpClient _http = HttpClient()
    ..connectionTimeout = const Duration(seconds: 8);
  WebSocket? _socket;
  Timer? _claimTimer;
  Timer? _heartbeat;
  Timer? _audioTimeout;
  int _seq = 0;
  int _received = 0;
  PairingPhase phase = PairingPhase.connecting;
  String? _offer;
  bool _startingAudio = false;
  MediaStream? _mic;
  RTCPeerConnection? _peer;

  bool get canStartAudio =>
      phase == PairingPhase.paired && _offer != null && !_startingAudio;
  bool get audioActive => _startingAudio || _mic != null;

  PairingSession(this.endpoint, this.room, this.onChange);

  Future<void> connect(String ticket) async {
    try {
      final pending = WebSocket.connect(
        endpoint.toString(),
        protocols: ['phone-talkie.phone.v1'],
        customClient: _http,
      );
      final socket = await pending.timeout(
        const Duration(seconds: 8),
        onTimeout: () {
          unawaited(
            pending.then<void>((lateSocket) async {
              await lateSocket.close();
            }, onError: (Object _, StackTrace _) {}),
          );
          throw TimeoutException('Signalling connection timed out');
        },
      );
      if (phase == PairingPhase.ended) {
        await socket.close();
        return;
      }
      _socket = socket;
      if (socket.protocol != 'phone-talkie.phone.v1') {
        finish('The service did not accept phone pairing.');
        return;
      }
      socket.listen(
        _receive,
        onError: (Object _) =>
            finish('Connection lost. Scan a new invitation.'),
        onDone: () => finish('Connection closed. Scan a new invitation.'),
      );
      _claimTimer = Timer(
        const Duration(seconds: 8),
        () => finish('Pairing timed out. Scan a new invitation.'),
      );
      _resetHeartbeat();
      _send('claim', {'ticket': ticket});
    } catch (_) {
      finish(
        endpoint.scheme == 'ws'
            ? 'Could not connect over USB. Restart the Chrome receiver, restore USB forwarding, and scan a fresh QR code.'
            : 'Could not reach the pairing service. Check the connection and scan again.',
      );
    }
  }

  void _resetHeartbeat() {
    _heartbeat?.cancel();
    _heartbeat = Timer(
      const Duration(seconds: 30),
      () => finish('Connection timed out. Scan again.'),
    );
  }

  void _send(String type, [Map<String, Object> payload = const {}]) {
    _socket?.add(
      jsonEncode({
        'v': 1,
        'room': room,
        'seq': ++_seq,
        'type': type,
        'payload': payload,
      }),
    );
  }

  void _receive(dynamic data) {
    if (phase == PairingPhase.ended) return;
    try {
      if (data is! String ||
          data.length > 65536 ||
          utf8.encode(data).length > 65536) {
        throw const FormatException();
      }
      final value = jsonDecode(data);
      if (value is! Map<String, dynamic> ||
          value['v'] is! int ||
          value['v'] != 1 ||
          value['seq'] is! int ||
          (value['seq'] as int) <= _received ||
          (value['seq'] as int) > 9007199254740991 ||
          value['payload'] is! Map) {
        throw const FormatException();
      }
      final messageRoom = value['room'];
      if (value.containsKey('room') && messageRoom != room) {
        throw const FormatException();
      }
      _received = value['seq'] as int;
      final payload = value['payload'] as Map;
      switch (value['type']) {
        case 'ping':
          if (payload.isNotEmpty) throw const FormatException();
          _resetHeartbeat();
          _send('pong');
        case 'paired':
          final code = payload['code'];
          if (messageRoom != room ||
              phase != PairingPhase.connecting ||
              payload['peerLabel'] != 'web' ||
              code is! String ||
              !RegExp(r'^[0-9]{6}$').hasMatch(code)) {
            throw const FormatException();
          }
          _claimTimer?.cancel();
          phase = PairingPhase.compare;
          onChange(phase, 'Compare this code with the one in Chrome.', code);
        case 'confirmed':
          if (messageRoom != room ||
              phase != PairingPhase.waiting ||
              payload['audioAllowed'] != false) {
            throw const FormatException();
          }
          phase = PairingPhase.paired;
          onChange(phase, 'Paired with Chrome. Audio is off.', null);
        case 'audio.offer':
          final sdp = payload['sdp'];
          if (messageRoom != room ||
              phase != PairingPhase.paired ||
              _offer != null ||
              sdp is! String ||
              sdp.length > 16000 ||
              !RegExp(r'^m=audio ', multiLine: true).hasMatch(sdp) ||
              RegExp(r'^m=', multiLine: true).allMatches(sdp).length != 1 ||
              !sdp.split(RegExp(r'\r?\n')).contains('a=recvonly')) {
            throw const FormatException();
          }
          _offer = sdp;
          onChange(
            phase,
            'Tap Start to share your microphone with Chrome.',
            null,
          );
        case 'end':
          if (messageRoom != room) throw const FormatException();
          finish(
            payload['reason'] == 'REJECTED'
                ? 'Pairing was declined.'
                : 'Pairing ended. Scan a new invitation.',
          );
        case 'error':
          finish(
            payload['code'] == 'BUSY'
                ? 'Invitation is already in use. Create a new one in Chrome.'
                : 'Pairing failed. Create a new invitation in Chrome.',
          );
        default:
          throw const FormatException();
      }
    } catch (_) {
      finish('Invalid response from the pairing service. Scan again.');
    }
  }

  void confirm() {
    if (phase != PairingPhase.compare) return;
    phase = PairingPhase.waiting;
    _send('confirm');
    onChange(phase, 'Waiting for confirmation in Chrome.', null);
  }

  void reject() {
    if (phase != PairingPhase.compare && phase != PairingPhase.waiting) return;
    _send('reject');
    finish('Pairing declined.');
  }

  void end() {
    if (phase != PairingPhase.connecting && phase != PairingPhase.ended) {
      _send('end', {'reason': 'USER_ENDED'});
    }
    finish('Pairing ended.');
  }

  Future<void> startAudio() async {
    if (!canStartAudio) return;
    _startingAudio = true;
    _audioTimeout = Timer(const Duration(seconds: 30), () {
      finish('Audio setup timed out. Pair again to retry.');
    });
    onChange(phase, 'Starting the microphone…', null);
    try {
      final mic = await navigator.mediaDevices.getUserMedia({
        'audio': true,
        'video': false,
      });
      if (phase == PairingPhase.ended) {
        await _stopMic(mic);
        return;
      }
      _mic = mic;
      final tracks = mic.getAudioTracks();
      if (tracks.length != 1) throw StateError('Expected one audio track');
      final track = tracks.single;
      track.enabled = false;
      final peer = await createPeerConnection({
        'iceServers': [],
        'sdpSemantics': 'unified-plan',
      });
      if (phase == PairingPhase.ended) {
        await peer.close();
        await peer.dispose();
        return;
      }
      _peer = peer;
      peer.onConnectionState = (state) {
        if (phase == PairingPhase.ended) return;
        if (state == RTCPeerConnectionState.RTCPeerConnectionStateConnected) {
          _audioTimeout?.cancel();
          track.enabled = true;
          onChange(phase, 'Microphone on. Enable sound in Chrome.', null);
        } else if (state ==
                RTCPeerConnectionState.RTCPeerConnectionStateFailed ||
            state ==
                RTCPeerConnectionState.RTCPeerConnectionStateDisconnected) {
          finish('Audio connection lost. Pair again to retry.');
        }
      };
      await peer.setRemoteDescription(RTCSessionDescription(_offer, 'offer'));
      final transceiver = (await peer.getTransceivers()).single;
      await transceiver.setDirection(TransceiverDirection.SendOnly);
      await transceiver.sender.replaceTrack(track);
      final gathered = Completer<void>();
      const complete = RTCIceGatheringState.RTCIceGatheringStateComplete;
      peer.onIceGatheringState = (state) {
        if (state == complete && !gathered.isCompleted) gathered.complete();
      };
      await peer.setLocalDescription(await peer.createAnswer());
      if (await peer.getIceGatheringState() != complete) {
        await gathered.future.timeout(const Duration(seconds: 8));
      }
      final answer = await peer.getLocalDescription();
      if (phase == PairingPhase.ended) return;
      final sdp = answer?.sdp;
      if (sdp == null) throw StateError('Missing audio answer');
      _send('audio.answer', {'sdp': sdp});
      if (await peer.getConnectionState() !=
              RTCPeerConnectionState.RTCPeerConnectionStateConnected &&
          phase != PairingPhase.ended) {
        onChange(phase, 'Connecting microphone audio…', null);
      }
    } catch (_) {
      finish(
        'Could not start audio. Check microphone permission, then pair again.',
      );
    }
  }

  static Future<void> _stopMic(MediaStream mic) async {
    for (final track in mic.getTracks()) {
      track.enabled = false;
      await track.stop();
    }
    await mic.dispose();
  }

  void finish(String message, {bool notify = true}) {
    if (phase == PairingPhase.ended) return;
    phase = PairingPhase.ended;
    final mic = _mic;
    _mic = null;
    if (mic != null) unawaited(_stopMic(mic).catchError((Object _) {}));
    final peer = _peer;
    _peer = null;
    if (peer != null) {
      unawaited(
        peer.close().whenComplete(peer.dispose).catchError((Object _) {}),
      );
    }
    _claimTimer?.cancel();
    _heartbeat?.cancel();
    _audioTimeout?.cancel();
    final socket = _socket;
    _socket = null;
    if (socket == null) {
      _http.close(force: true);
    } else {
      unawaited(_close(socket));
    }
    if (notify) onChange(phase, message, null);
  }

  Future<void> _close(WebSocket socket) async {
    try {
      await socket.close().timeout(const Duration(seconds: 2));
    } catch (_) {
      // The session is already ended locally.
    } finally {
      _http.close(force: true);
    }
  }
}
