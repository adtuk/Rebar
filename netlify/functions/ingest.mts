import type { Context } from "@netlify/functions";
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

export default async (req: Request, _context: Context) => {
  if (req.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const sourceType = String(body.sourceType ?? body.source_type ?? "text");
    const title = String(body.title ?? "Untitled Standard").trim() || "Untitled Standard";
    const text = String(body.text ?? body.content ?? body.url ?? "").trim();

    if (!text) {
      return Response.json({ error: "No text or URL provided." }, { status: 400 });
    }

    let summary = "";
    if (process.env.GEMINI_API_KEY) {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const res = await ai.models.generateContent({
        model: "gemini-2.5-flash",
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
};
