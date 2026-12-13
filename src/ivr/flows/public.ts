import { G } from "@/ivr/engine";
import type { Line } from "@/ivr/session";

/** 1 (הרשמה, לאורח) והשלוחות הציבוריות 7, 8, 9 */
export async function publicExtension(line: Line, key: string): Promise<void> {
  void key;
  line.d.say(G.closed);
}
