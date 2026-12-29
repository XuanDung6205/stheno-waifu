import argparse

from src.core.conversation import Conversation
from scripts.hardware_monitor import start_hardware_monitor
from src.voice.voice_controller import SthenoVoice
from src.voice.STT.microphone import MicrophoneSTT
from src.voice.STT.Vietnote.vietnote_engine import VietNoteEngine

ENABLE_NER = False  # Set to False to skip the ~500 MB NER model.


def display_memories(memories: list[dict]):
    print("\n========== EXTRACTED MEMORIES ==========")

    if not memories:
        print("[INFO] Không có thông tin mới cần ghi nhớ.")
    else:
        for index, memory in enumerate(memories, start=1):
            print(f"\nMemory #{index}")
            print(f"  Category:   {memory['category']}")
            print(f"  Subject:    {memory['subject']}")
            print(f"  Content:    {memory['content']}")
            print(f"  Importance: {memory['importance']}/5")

    print("\n========================================")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--text-only",
        action="store_true",
        help="Disable microphone input and voice output.",
    )
    args = parser.parse_args()

    microphone = None
    omni_voice = None
    if not args.text_only:
        stt_engine = VietNoteEngine()
        microphone = MicrophoneSTT(stt_engine)

    conversation = Conversation(
        max_history_turns=10,
        enable_ner=ENABLE_NER,
    )
    stop_hardware_monitor = None
    # Comment this line to disable terminal hardware statistics.
    # stop_hardware_monitor = start_hardware_monitor(ner_enabled=ENABLE_NER)

    print("==============================")
    print("       STHENO CHAT")
    print("==============================")
    print("Commands:")
    print("  /reset  - Reset conversation")
    print("  /exit   - Exit application")
    print("==============================")

    try:
        while True:

            message = input("\nDũng: ").strip()

            if not message and microphone is not None:
                message = microphone.listen_once().text.strip()

            if not message:
                print("[STT] Không nhận dạng được giọng nói.")
                continue

            command = message.lower()

            if command in ["/exit", "/quit"]:
                print("\nStheno: Tạm biệt anh nhé!")
                break

            if command == "/reset":
                title = input(
                    "\nNhập tên cuộc trò chuyện mới: "
                ).strip()

                if not title:
                    title = "New conversation"

                conversation.reset(title)

                print(
                    "\n[OK] New conversation started!"
                    " Previous history preserved."
                )
                continue

            try:
                print("\nStheno đang suy nghĩ...")

                response = conversation.send(message)

                # Display normal AI response
                print("\n========== STHENO RESPONSE ==========")
                print(f"\nStheno: {response['content']}")
                print("=====================================")

                

                if not args.text_only:
                    try:
                        if omni_voice is None:
                            voice = SthenoVoice()
                            voice.initialize()
                            omni_voice = voice
                        omni_voice.speak(response["content"])
                    except Exception as error:
                        print(f"\n[VOICE ERROR] {error}")

                # Display extracted memories
                memories = response["memories"]

                display_memories(memories)

            except (RuntimeError, ValueError, TypeError) as error:
                print(f"\n[ERROR] {error}")

    except KeyboardInterrupt:
        print("\n\nStheno: Hẹn gặp lại anh nhé!")
    finally:
        try:
            if omni_voice is not None:
                omni_voice.shutdown()
        finally:
            if stop_hardware_monitor is not None:
                stop_hardware_monitor()


if __name__ == "__main__":
    main()
