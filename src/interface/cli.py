from src.core.conversation import Conversation
from src.voice.voice_controller import SthenoVoice
from src.voice.STT.microphone import MicrophoneSTT
from src.voice.STT.Vietnote.vietnote_engine import VietNoteEngine
from src.memory.vector.query_embedder import HorizonQueryEmbedder
from src.memory.vector.search_vector import search_memories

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
    embedder = HorizonQueryEmbedder.get_instance()

    stt_engine = VietNoteEngine()
    stt_engine.initialize()

    microphone = MicrophoneSTT(stt_engine)

    conversation = Conversation(
        max_history_turns=10
    )

    # nói
    OmniVoice = SthenoVoice()
    OmniVoice.initialize()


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

            #/////////////////////////////////
            # input("\nNhấn Enter để nói...")
            # result = microphone.listen_once()
            # message = result.text.strip()
            #////////////////////////////////

            if not message:
                print("[STT] Không nhận dạng được giọng nói.")
                continue

            # print(f"\nDũng: {message}")

            if not message:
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

                # truyền xuống để xử lý vector và trả về memory
                searchMemories = search_memories(user_message=message,
                        conversation_id=conversation.conversation_id,
                          embedder=embedder)

                response = conversation.send(message, searchMemories)

                # Display normal AI response
                print("\n========== STHENO RESPONSE ==========")
                print(f"\nStheno: {response['content']}")
                print("=====================================")

                

                # Voice output
                try:
                    OmniVoice.speak(response["content"])
                except Exception as error:
                    print(f"\n[VOICE ERROR] {error}")

                # Display extracted memories
                memories = response["memories"]

                display_memories(memories)

            except (RuntimeError, ValueError, TypeError) as error:
                print(f"\n[ERROR] {error}")

    except KeyboardInterrupt:
        print("\n\nStheno: Hẹn gặp lại anh nhé!")


if __name__ == "__main__":
    main()
