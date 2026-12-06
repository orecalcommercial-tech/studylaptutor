// server.js — StudyLap backend: /api/generate powered by YOUR Hugging Face Space (no OpenAI)
//
// npm install express cors @gradio/client
// package.json needs:  "type": "module"
//
// Environment variables (set in Render -> Environment):
//   HF_TOKEN       your Hugging Face token (backend only)
//   HF_SPACE_ID    default "boyatilak123/studylapv4"
//   HF_API_NAME    default "/predict"  (check your Space's "Use via API" page)
//   HF_VISION      "true" only if your Space accepts images as a 2nd input
//   PORT           provided by Render

import express from "express";
import cors from "cors";
import { Client, handle_file } from "@gradio/client";

const SPACE_ID = process.env.HF_SPACE_ID || "boyatilak123/studylapv4";
const API_NAME = process.env.HF_API_NAME || "/predict";
const VISION = process.env.HF_VISION === "true";
const HF_TOKEN = process.env.HF_TOKEN;

const app = express();
app.use(cors());
app.use(express.json({ limit: "50mb" })); // answer-sheet images are large

// ---- Hugging Face connection (cached, with wake-up logging) ----
let clientPromise = null;
function getClient() {
  if (!HF_TOKEN) throw new Error("HF_TOKEN is not set on the server.");
  if (!clientPromise) {
    clientPromise = Client.connect(SPACE_ID, {
      token: HF_TOKEN,    // newer @gradio/client versions
      hf_token: HF_TOKEN, // older versions (the unused one is ignored)
      status_callback: (s) => {
        const st = s?.status;
        if (st === "sleeping") console.log(`[HF] ${SPACE_ID} is sleeping, waking up...`);
        else if (st === "building" || st === "starting") console.log(`[HF] ${SPACE_ID} ${st}...`);
        else if (st && /error/i.test(st)) console.error(`[HF] ${SPACE_ID} ${st}: ${s.message || s.detail || ""}`);
        else console.log(`[HF] status: ${st}`);
      },
    }).catch((e) => {
      clientPromise = null; // retry next request
      throw new Error(`Cannot connect to Space "${SPACE_ID}": ${e?.message || e}`);
    });
  }
  return clientPromise;
}

// Gradio may return a string, a chat history array, or an object — normalise to text.
function toText(out) {
  if (out == null) return "";
  if (typeof out === "string") return out;
  if (Array.isArray(out)) {
    const last = out[out.length - 1];
    if (Array.isArray(last)) return toText(last[last.length - 1]); // [[user, bot], ...]
    if (last && typeof last === "object") return toText(last.content ?? last.text ?? last);
    return out.map(toText).join("\n");
  }
  if (typeof out === "object") return toText(out.content ?? out.text ?? out.value ?? JSON.stringify(out));
  return String(out);
}

async function callModel(prompt, images) {
  const client = await getClient();
  const inputs = [prompt];
  if (images?.length) {
    if (!VISION) {
      throw new Error("This model is text-only. Set HF_VISION=true if your Space accepts images.");
    }
    // frontend sends raw base64 JPEG strings
    const files = images.map((b64) =>
      handle_file(new Blob([Buffer.from(b64, "base64")], { type: "image/jpeg" }))
    );
    inputs.push(files);
  }
  const res = await client.predict(API_NAME, inputs);
  return toText(res?.data?.[0]).trim();
}

// ---- Routes ----
// The frontend pings GET / to wake the server; also pre-warm the HF Space.
app.get("/", (_req, res) => {
  if (HF_TOKEN) getClient().catch(() => {});
  res.send("StudyLap API running");
});

app.post("/api/generate", async (req, res) => {
  const { prompt, images } = req.body || {};
  if (!prompt || typeof prompt !== "string") {
    return res.status(400).json({ error: "prompt is required" });
  }
  try {
    const result = await callModel(prompt, Array.isArray(images) ? images : null);
    if (!result) throw new Error("Model returned an empty response.");
    res.json({ result }); // exactly what index.html reads: d.result
  } catch (e) {
    const msg = String(e?.message || e);
    console.error("[generate]", msg);
    const status = /401|403|unauthor/i.test(msg) ? 502 : /quota|rate/i.test(msg) ? 429 : 500;
    res.status(status).json({ error: msg });
  }
});

app.listen(process.env.PORT || 3000, () => console.log("StudyLap API listening"));
