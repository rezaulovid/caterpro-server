import { z } from "zod";

function replaceControlCharacters(
  value: string,
  preserveNewlines = false
): string {
  let result = "";

  for (const character of value) {
    const code = character.charCodeAt(0);
    if (preserveNewlines && code === 10) {
      result += "\n";
    } else if (code < 32 || code === 127) {
      result += " ";
    } else {
      result += character;
    }
  }

  return result;
}

function sanitizeSingleLine(value: string): string {
  return replaceControlCharacters(value).replace(/\s+/g, " ").trim();
}

function sanitizeMessage(value: string): string {
  return replaceControlCharacters(value.replace(/\r\n?/g, "\n"), true)
    .split("\n")
    .map((line) => line.replace(/ +/g, " ").trim())
    .join("\n")
    .trim();
}

function isValidPhone(value: string): boolean {
  if (!value) return true;

  const digits = value.replace(/\D/g, "");
  return (
    /^\+?[0-9][0-9\s().-]*$/.test(value) &&
    digits.length >= 7 &&
    digits.length <= 15
  );
}

const singleLine = (minimum: number, maximum: number, label: string) =>
  z
    .string()
    .transform(sanitizeSingleLine)
    .pipe(
      z
        .string()
        .min(minimum, `${label} must be at least ${minimum} characters.`)
        .max(maximum, `${label} must be ${maximum} characters or fewer.`)
    );

export const contactInquirySchema = z.object({
  name: singleLine(2, 120, "Name"),
  email: z
    .string()
    .transform(sanitizeSingleLine)
    .pipe(
      z
        .string()
        .max(254, "Email address is too long.")
        .email("Enter a valid email address.")
    )
    .transform((value) => value.toLowerCase()),
  phone: z
    .string()
    .transform(sanitizeSingleLine)
    .pipe(
      z
        .string()
        .max(40, "Phone number is too long.")
        .refine(isValidPhone, "Enter a valid phone number.")
    )
    .transform((value) => value || null)
    .optional(),
  subject: singleLine(3, 160, "Subject"),
  message: z
    .string()
    .transform(sanitizeMessage)
    .pipe(
      z
        .string()
        .min(10, "Message must be at least 10 characters.")
        .max(5000, "Message must be 5,000 characters or fewer.")
    ),
});

export type ContactInquiryInput = z.infer<typeof contactInquirySchema>;
