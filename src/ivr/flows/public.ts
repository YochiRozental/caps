import { Nav } from "@/ivr/engine";
import type { Line } from "@/ivr/session";
import { info } from "@/ivr/flows/info";
import { pricing } from "@/ivr/flows/pricing";
import { service } from "@/ivr/flows/service";
import { register } from "@/ivr/flows/register";

/** 1 (הרשמה, לאורח) והשלוחות הציבוריות 7, 8, 9. כוכבית בראש השלוחה חוזרת לתפריט שממנו נכנסו */
export async function publicExtension(line: Line, key: string): Promise<void> {
  try {
    if (key === "1") await register(line);
    else if (key === "7") await info(line);
    else if (key === "8") await pricing(line);
    else if (key === "9") await service(line);
  } catch (err) {
    if (!(err instanceof Nav) || err.to !== "back") throw err;
  }
}
