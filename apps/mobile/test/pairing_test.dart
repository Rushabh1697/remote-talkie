import 'dart:convert';
import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:phone_talkie/pairing.dart';

void main() {
  test('loopback debug connection failure explains USB recovery', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((request) {
      request.response.statusCode = HttpStatus.serviceUnavailable;
      unawaited(request.response.close());
    });
    final status = Completer<String>();
    final phone = PairingSession(
      Uri.parse('ws://127.0.0.1:${server.port}/v1/signal'),
      'synthetic-room',
      (phase, message, _) {
        if (phase == PairingPhase.ended) status.complete(message);
      },
    );
    addTearDown(() => phone.finish(''));
    await phone.connect('synthetic-ticket-not-secret');
    expect(await status.future, contains('restore USB forwarding'));
  });

  test(
    'Dart phone pairs and waits for explicit Start after an audio offer',
    () async {
      final node = await Process.start(
        'node',
        ['services/signalling/main.ts'],
        workingDirectory: '../..',
        environment: {
          'PORT': '0',
          'PUBLIC_ORIGIN': 'https://audio.example.test',
        },
      );
      addTearDown(() async {
        node.kill();
        await node.exitCode;
      });
      final output = node.stdout
          .transform(utf8.decoder)
          .transform(const LineSplitter());
      final line = await output.first.timeout(const Duration(seconds: 5));
      final base = RegExp(r'127\.0\.0\.1:\d+').firstMatch(line)!.group(0)!;
      final url = 'ws://$base/v1/signal';
      final web = await WebSocket.connect(
        url,
        protocols: ['phone-talkie.web.v1'],
        headers: {'Origin': 'https://audio.example.test'},
      );
      addTearDown(() async {
        await web.close().timeout(const Duration(seconds: 2));
      });
      final messages = StreamIterator(web);
      addTearDown(messages.cancel);
      Future<Map<String, dynamic>> next() async {
        expect(
          await messages.moveNext().timeout(const Duration(seconds: 5)),
          isTrue,
        );
        return jsonDecode(messages.current as String) as Map<String, dynamic>;
      }

      web.add(jsonEncode({'v': 1, 'seq': 1, 'type': 'create', 'payload': {}}));
      final created = await next();
      final invitation = Invitation.parse(jsonEncode(created['payload']));
      final compare = Completer<String>();
      final paired = Completer<void>();
      final offered = Completer<void>();
      final phone = PairingSession(Uri.parse(url), invitation.room, (
        phase,
        _,
        code,
      ) {
        if (phase == PairingPhase.compare) compare.complete(code!);
        if (phase == PairingPhase.paired) {
          if (!paired.isCompleted) {
            paired.complete();
          } else if (!offered.isCompleted) {
            offered.complete();
          }
        }
      });
      addTearDown(() => phone.finish(''));
      await phone.connect(invitation.ticket);
      final webPaired = await next();
      expect(webPaired['type'], 'paired');
      expect(
        await compare.future.timeout(const Duration(seconds: 5)),
        webPaired['payload']['code'],
      );
      phone.confirm();
      web.add(
        jsonEncode({
          'v': 1,
          'seq': 2,
          'room': invitation.room,
          'type': 'confirm',
          'payload': {},
        }),
      );
      expect((await next())['type'], 'confirmed');
      await paired.future.timeout(const Duration(seconds: 5));
      expect(phone.canStartAudio, isFalse);
      web.add(
        jsonEncode({
          'v': 1,
          'seq': 3,
          'room': invitation.room,
          'type': 'audio.offer',
          'payload': {
            'sdp':
                'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=recvonly\r\n'
                'a=candidate:1 1 udp 1 192.0.2.1 12345 typ host\r\n',
          },
        }),
      );
      await offered.future.timeout(const Duration(seconds: 5));
      expect(phone.canStartAudio, isTrue);
      expect(phone.audioActive, isFalse);
      phone.end();
      expect((await next())['payload'], {'reason': 'USER_ENDED'});
    },
  );

  test('shared invitation fixtures match the Android parser', () {
    final fixture = jsonDecode(
      File('../../packages/protocol/fixtures/invitations.v1.json')
          .readAsStringSync(),
    ) as Map;
    final now = DateTime.fromMillisecondsSinceEpoch(1000000);
    for (final value in fixture['valid'] as List) {
      expect(Invitation.parse(jsonEncode(value), now: now).room, value['room']);
    }
    for (final value in fixture['invalid'] as List) {
      expect(
        () => Invitation.parse(jsonEncode(value), now: now),
        throwsFormatException,
      );
    }
  });

  test('an expired invitation or a URL cannot initiate pairing', () {
    expect(
      () => Invitation.parse('https://example.test'),
      throwsFormatException,
    );
    expect(
      () => Invitation.parse(
        '{"v":1,"room":"room","ticket":"AAAAAAAAAAAAAAAAAAAAAA","exp":1}',
        now: DateTime.fromMillisecondsSinceEpoch(1000),
      ),
      throwsFormatException,
    );
    expect(
      () => signalEndpoint('ws://192.0.2.10/v1/signal', debug: true),
      throwsFormatException,
    );
    expect(
      () => signalEndpoint('ws://127.0.0.1:8787/v1/signal', debug: false),
      throwsFormatException,
    );
    expect(
      signalEndpoint('wss://example.test/v1/signal', debug: false).host,
      'example.test',
    );
  });
}
