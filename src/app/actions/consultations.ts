"use server";

import { readPriorConsultation, writeConsultation, type ConsultationInput } from "@/lib/consultations/service";

export async function saveConsultation(input: ConsultationInput) {
  return writeConsultation(input, false);
}

export async function publishConsultation(input: ConsultationInput) {
  return writeConsultation(input, true);
}

export async function readPreviousConsultation(bookingId: string, previousBookingId: string) {
  return readPriorConsultation(bookingId, previousBookingId);
}
