/**
 * לקוח קריאה בלבד לימות המשיח. רק שלוש פעולות מותרות כאן, ואף אחת מהן לא משנה דבר במערכת.
 * המפתח (YEMOT_CALLLOG_API_KEY) נשלח בכותרת authorization ולעולם לא נכתב ללוג או לכתובת.
 */
const BASE = "https://www.call2all.co.il/ym/api/";
type Method = "GetIVR2Dir" | "RenderYMGRFile" | "DownloadFile";

export class YemotError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

export type YemotFile = { name: string; path?: string; phone?: string; mtime?: string; duration?: number };

export function createYemotClient(key: string, fetchImpl: typeof fetch = fetch) {
  async function request(method: Method, params: Record<string, string>) {
    let res: Response;
    try {
      res = await fetchImpl(BASE + method, { method: "POST", headers: { authorization: key }, body: new URLSearchParams(params), signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new YemotError("network");
    }
    if (!res.ok) throw new YemotError(`http_${res.status}`);
    return res;
  }
  async function json(method: Method, params: Record<string, string>) {
    const body = (await (await request(method, params)).json().catch(() => null)) as { responseStatus?: string; messageCode?: unknown; message?: unknown } | null;
    if (!body || body.responseStatus !== "OK") throw new YemotError(`${method}: ${String(body?.messageCode ?? body?.responseStatus ?? "bad_response")}`);
    return body as Record<string, unknown>;
  }
  return {
    async listFiles(path: string) {
      return ((await json("GetIVR2Dir", { path: `ivr2:${path}` })).files ?? []) as YemotFile[];
    },
    async report(path: string) {
      return ((await json("RenderYMGRFile", { wath: `ivr2:${path}`, convertType: "json", notLoadLang: "1" })).data ?? []) as Record<string, string>[];
    },
    async download(path: string) {
      const res = await request("DownloadFile", { path: `ivr2:${path}` });
      // שגיאה מגיעה כ-JSON עם סטטוס 200
      if (res.headers.get("content-type")?.includes("json")) throw new YemotError("DownloadFile");
      return res.arrayBuffer();
    },
  };
}
export type YemotClient = ReturnType<typeof createYemotClient>;

export function yemotClientFromEnv(env: Record<string, string | undefined> = process.env): YemotClient | null {
  const key = env.YEMOT_CALLLOG_API_KEY?.trim();
  return key ? createYemotClient(key) : null;
}
