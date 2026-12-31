import type {
    MemoryCategory,
    MemoryImportance,
    MemoryItem,
    MemorySubject,
} from "../types/settings";

const MEMORY_API_URL = "http://127.0.0.1:8000/api/memories";

interface MemoryApiRecord {
    id: number;
    subject: MemorySubject;
    category: string;
    content: string;
    importance: number;
    pinned: boolean;
    created_at: string;
    aliases: string[];
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, {
        ...init,
        headers: {
            "Content-Type": "application/json",
            ...init?.headers,
        },
    });
    if (!response.ok) {
        let detail = `Memory API trả về HTTP ${response.status}.`;
        try {
            const body = (await response.json()) as { detail?: string };
            if (body.detail) detail = body.detail;
        } catch {
            // Giữ lỗi HTTP mặc định khi server không trả JSON.
        }
        throw new Error(detail);
    }
    return (await response.json()) as T;
}

function toMemoryItem(record: MemoryApiRecord): MemoryItem {
    return {
        id: record.id,
        subject: record.subject,
        text: record.content,
        category: record.category,
        importance: record.importance,
        aliases: record.aliases,
        pinned: record.pinned,
        createdAt: record.created_at,
    };
}

export async function fetchMemories(): Promise<MemoryItem[]> {
    const records = await request<MemoryApiRecord[]>(MEMORY_API_URL);
    return records.map(toMemoryItem);
}

export async function createMemory(input: {
    subject: MemorySubject;
    content: string;
    aliases: string[];
    category: MemoryCategory;
    importance: MemoryImportance;
}): Promise<MemoryItem> {
    const record = await request<MemoryApiRecord>(MEMORY_API_URL, {
        method: "POST",
        body: JSON.stringify(input),
    });
    return toMemoryItem(record);
}

export async function updateMemory(
    id: number,
    input: {
        subject: MemorySubject;
        content: string;
        aliases: string[];
        category: MemoryCategory;
        importance: MemoryImportance;
    },
): Promise<MemoryItem> {
    const record = await request<MemoryApiRecord>(`${MEMORY_API_URL}/${id}`, {
        method: "PUT",
        body: JSON.stringify(input),
    });
    return toMemoryItem(record);
}

export async function setMemoryPinned(id: number, pinned: boolean): Promise<void> {
    await request<{ ok: boolean }>(`${MEMORY_API_URL}/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ pinned }),
    });
}

export async function deleteMemory(id: number): Promise<void> {
    await request<{ ok: boolean }>(`${MEMORY_API_URL}/${id}`, {
        method: "DELETE",
    });
}

export async function clearMemories(): Promise<number> {
    const result = await request<{ deleted: number }>(MEMORY_API_URL, {
        method: "DELETE",
    });
    return result.deleted;
}
