interface SpeechBubbleProps {
    text: string;
    visible: boolean;
    chunkKey: number;
}

export function SpeechBubble({ text, visible, chunkKey }: SpeechBubbleProps) {
    return (
        <div
            className={`stheno-bubble ${visible ? "is-visible" : ""}`}
            aria-live="polite"
        >
            <p key={chunkKey} className="stheno-bubble-text">
                {text}
            </p>
        </div>
    );
}