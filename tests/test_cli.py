import io
import sys
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

from src.interface import cli


class CLITests(unittest.TestCase):
    def test_ner_toggle_is_passed_to_conversation(self):
        conversation_kwargs = {}

        def create_conversation(**kwargs):
            conversation_kwargs.update(kwargs)
            return object()

        with (
            patch.object(sys, "argv", ["cli", "--text-only"]),
            patch("builtins.input", return_value="/exit"),
            patch.object(cli, "ENABLE_NER", False),
            patch.object(cli, "Conversation", side_effect=create_conversation),
            redirect_stdout(io.StringIO()),
        ):
            cli.main()

        self.assertIs(conversation_kwargs["enable_ner"], False)

    def test_voice_worker_loads_on_first_response_and_shuts_down(self):
        class FakeSTT:
            initialize_calls = 0

            def initialize(self):
                self.initialize_calls += 1

        class FakeVoice:
            def __init__(self):
                self.initialize_calls = 0
                self.spoken = []
                self.shutdown_calls = 0

            def initialize(self):
                self.initialize_calls += 1

            def speak(self, text):
                self.spoken.append(text)

            def shutdown(self):
                self.shutdown_calls += 1

        stt = FakeSTT()
        voices = []

        class FakeConversation:
            def send(self, message):
                assert not voices
                assert message == "xin chào"
                return {"content": "Xin chào anh.", "memories": []}

        with (
            patch.object(sys, "argv", ["cli"]),
            patch("builtins.input", side_effect=["xin chào", "/exit"]),
            patch.object(cli, "VietNoteEngine", return_value=stt),
            patch.object(cli, "MicrophoneSTT", return_value=object()),
            patch.object(cli, "Conversation", return_value=FakeConversation()),
            patch.object(
                cli,
                "SthenoVoice",
                side_effect=lambda: voices.append(FakeVoice()) or voices[-1],
            ),
            redirect_stdout(io.StringIO()),
        ):
            cli.main()

        self.assertEqual(stt.initialize_calls, 0)
        self.assertEqual(len(voices), 1)
        self.assertEqual(voices[0].initialize_calls, 1)
        self.assertEqual(voices[0].spoken, ["Xin chào anh."])
        self.assertEqual(voices[0].shutdown_calls, 1)
