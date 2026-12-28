import type { Context } from "@netlify/functions";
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

export default async (req: Request, _context: Context) => {
  if (req.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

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

    const sourcesContext = snapshot.docs
      .map((doc, i) => {
        const d = doc.data();
        const title = d.title || `Source ${i + 1}`;
        const content = String(d.content ?? d.summary ?? "").slice(0, 3000);
        return `[${i + 1}] ${title}\n${content}`;
      })
      .join("\n\n---\n\n");

    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const prompt = sourcesContext
      ? `You are a civil/structural engineering rebar standards assistant. Answer the user's question using ONLY the reference sources below, and cite source titles/numbers point-by-point. If the sources do not cover it, say so clearly.\n\nReference Sources:\n${sourcesContext}\n\nQuestion: ${question}`
      : `You are a civil/structural engineering rebar standards assistant. No reference sources are stored yet, so briefly answer the question and note that no saved standards were found in Firestore.\n\nQuestion: ${question}`;

    const res = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: prompt,
    });

    const answer = res.text ?? "No answer generated.";
    return Response.json({
      ok: true,
      answer,
      reply: answer,
      sourcesUsed: snapshot.size,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to answer question.";
    console.error("chat error:", err);
    return Response.json({ error: message }, { status: 500 });
  }
};
