"use client";

import { useState, type InputHTMLAttributes } from "react";
import { Icon } from "@/components/ui";

type PasswordInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type">;

/** שדה סיסמה עם כפתור עין להצגה/הסתרה של הטקסט שהוקלד. */
export function PasswordInput({ className = "field", ...props }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      <input {...props} type={visible ? "text" : "password"} className={`${className} pl-10!`} />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? "הסתרת סיסמה" : "הצגת סיסמה"}
        aria-pressed={visible}
        title={visible ? "הסתרת סיסמה" : "הצגת סיסמה"}
        className="absolute inset-y-0 left-0 flex items-center px-3 text-stone-400 hover:text-stone-600 focus-visible:text-brand-700 focus-visible:outline-none"
      >
        <Icon name={visible ? "eyeOff" : "eye"} className="w-5 h-5" />
      </button>
    </div>
  );
}
