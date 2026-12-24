import { after, NextResponse, type NextRequest } from "next/server";
import { createImapSource, mailConfigFromEnv } from "@/lib/mail";
import { blobLibraryStore, loadLibrary } from "@/lib/workout/library";
import { demoLibrary } from "@/lib/workout/demo";
import { appTimeZone, todayIn } from "@/lib/date";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/library — past rides (before today, newest first) for "Bail out".
 * Authorization: Bearer <APP_TOKEN>. ?demo=1 serves the redacted samples.
 */
export async function GET(req: NextRequest) {
  const today = todayIn(appTimeZone());
  if (req.nextUrl.searchParams.get("demo") === "1") return NextResponse.json({ days: demoLibrary(today) });

  const token = process.env.APP_TOKEN?.trim();
  const provided = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!token || provided !== token) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const ftp = process.env.FTP_WATTS ? Number(process.env.FTP_WATTS) : undefined;
  const thr = process.env.THR_BPM ? Number(process.env.THR_BPM) : undefined;
  const started = Date.now();
  try {
    const { days, save } = await loadLibrary({ store: blobLibraryStore(), live: () => createImapSource(mailConfigFromEnv()), opts: { ftp, thr } });
    if (save) after(() => save().catch((err) => console.error("library write failed", err)));
    console.info(`library ${days.length} rides source=${save ? "live" : "saved"} ${Date.now() - started}ms`);
    return NextResponse.json({ days: days.filter((d) => d.date < today) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: "Couldn't read past rides", detail: message.slice(0, 200) }, { status: 502 });
  }
}
