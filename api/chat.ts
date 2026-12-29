import { initializeApp, getApps, cert, type ServiceAccount } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { GoogleGenAI } from "@google/genai";

function getDb() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) {
    throw new Error("Missing FIREBASE_SERVICE_ACCOUNT environment variable.");
  }

  const parsed = JSON.parse(raw) as ServiceAccount & { private_key?: string };
  if (parsed.private_key) {
    parsed.private_key = parsed.private_key.replace(/\\n/g, "\n");
  }

  if (!getApps().length) {
    initializeApp({ credential: cert(parsed) });
  }
  return getFirestore();
}

function extractUrl(data: Record<string, unknown>): string {
  const candidates = [data.url, data.sourceUrl, data.source_url, data.content, data.summary];
  for (const val of candidates) {
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (/^https?:\/\/\S+$/i.test(trimmed)) {
        return trimmed;
      }
    }
  }
  return "";
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const question = String(body.question ?? body.message ?? body.prompt ?? "").trim();

    if (!question) {
      return Response.json({ error: "No question provided." }, { status: 400 });
    }

    if (!process.env.GEMINI_API_KEY) {
      return Response.json({ error: "Missing GEMINI_API_KEY environment variable." }, { status: 500 });
    }

    const db = getDb();
    const snapshot = await db
      .collection("rebar_sources")
      .orderBy("createdAt", "desc")
      .limit(20)
      .get();

    const seen = new Set<string>();
    const dedupedDocs = snapshot.docs.filter((doc) => {
      const d = doc.data() as Record<string, unknown>;
      const title = String(d.title ?? "").trim().toLowerCase();
      const url = extractUrl(d).toLowerCase();
      const contentKey = String(d.content ?? d.summary ?? "").trim().slice(0, 300).toLowerCase();
      const dedupeKey = `${title}|${url}|${contentKey}`;
      if (seen.has(dedupeKey)) return false;
      seen.add(dedupeKey);
      return true;
    });

    const sources = dedupedDocs.map((doc, i) => {
      const d = doc.data() as Record<string, unknown>;
      const url = extractUrl(d);
      const title =
        String(d.title ?? "").trim() ||
        (url ? new URL(url).hostname : `Source ${i + 1}`);
      return {
        id: doc.id,
        title,
        url,
        sourceType: String(d.sourceType ?? d.source_type ?? "text"),
      };
    });

    const sourcesContext = dedupedDocs
      .map((doc, i) => {
        const d = doc.data() as Record<string, unknown>;
        const meta = sources[i];
        const content = String(d.content ?? d.summary ?? "").slice(0, 3000);
        const locationLine = meta.url ? `\nURL: ${meta.url}` : "";
        return `[${i + 1}] ${meta.title}${locationLine}\n${content}`;
      })
      .join("\n\n---\n\n");

    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const prompt = sourcesContext
      ? `You are a civil/structural engineering rebar standards assistant. Answer the user's question using ONLY the reference sources below, and cite source titles (e.g., [IS 1786]) point-by-point rather than bare numbers. If the sources do not cover it, say so clearly.\n\nReference Sources:\n${sourcesContext}\n\nQuestion: ${question}`
      : `You are a civil/structural engineering rebar standards assistant. No reference sources are stored yet, so briefly answer the question and note that no saved standards were found in Firestore.\n\nQuestion: ${question}`;

    const res = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: prompt,
    });

    const answer = res.text ?? "No answer generated.";
    return Response.json({
      ok: true,
      answer,
      reply: answer,
      sources,
      sourcesUsed: sources.length,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to answer question.";
    console.error("chat error:", err);
    return Response.json({ error: message }, { status: 500 });
  }
}
