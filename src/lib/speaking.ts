import { z } from "zod";
import type { Titled } from "./types";

/** Owner-maintained copy for the public speaking page. */
export type SpeakingSettings = {
  topics: Titled[];
  formats: string[];
  past: string[];
  media_kit_url: string | null;
  enquiry_email: string | null;
};

export const speakingSettings = z.object({
  topics: z.array(z.object({ title: z.string().trim().max(120), detail: z.string().trim().max(400) })).max(20).default([]),
  formats: z.array(z.string().trim().max(80)).max(20).default([]),
  past: z.array(z.string().trim().max(200)).max(40).default([]),
  media_kit_url: z.url().max(500).or(z.literal("")).nullable().default(null),
  enquiry_email: z.email().or(z.literal("")).nullable().default(null),
});

export const speakingEnquiryInput = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email().max(254),
  organisation: z.string().trim().max(160).default(""),
  topic: z.string().trim().max(160).default(""),
  message: z.string().trim().min(20).max(4000),
  honeypot: z.string().max(0).optional().default(""),
});
