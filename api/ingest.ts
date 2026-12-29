import { initializeApp, getApps, cert, type ServiceAccount } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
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

export async function POST(req: Request) {
  try {
    const contentType = req.headers.get("content-type") || "";
    let body: Record<string, unknown> = {};

    if (
      contentType.includes("multipart/form-data") ||
      contentType.includes("application/x-www-form-urlencoded")
    ) {
      const form = await req.formData().catch(() => null);
      if (form) {
        body = Object.fromEntries(form.entries());
      }
    } else {
      body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    }

    const sourceType = String(body.sourceType ?? body.source_type ?? body.type ?? "text");
    const title =
      String(body.title ?? body.standardName ?? body.name ?? "Untitled Standard").trim() ||
      "Untitled Standard";
    const text = String(
      body.text ??
        body.textContent ??
        body.text_content ??
        body.content ??
        body.documentText ??
        body.document_text ??
        body.rawText ??
        body.input ??
        body.summary ??
        body.url ??
        ""
    ).trim();

    if (!text) {
      return Response.json({ error: "No text or URL provided." }, { status: 400 });
    }

    let summary = "";
    if (process.env.GEMINI_API_KEY) {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const res = await ai.models.generateContent({
        model: "gemini-3.5-flash-lite",
        contents: `Summarize this civil/structural engineering reference concisely in 2-3 bullet points:\n\n${text.slice(0, 12000)}`,
      });
      summary = res.text ?? "";
    }

    const db = getDb();
    const docRef = await db.collection("rebar_sources").add({
      sourceType,
      title,
      content: text,
      summary,
      createdAt: FieldValue.serverTimestamp(),
    });

    return Response.json({ ok: true, id: docRef.id, summary });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to store source.";
    console.error("ingest error:", err);
    return Response.json({ error: message }, { status: 500 });
  }
}
