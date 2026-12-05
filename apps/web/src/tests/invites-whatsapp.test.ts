import { describe, expect, it } from "vitest";
import { inviteWhatsAppText, whatsappInviteUrl } from "@/lib/invites/whatsapp";

const base = {
  employeeName: "Rudra Narayan Behera",
  companyName: "Brightway Distributors",
  link: "https://hrms.flowacord.com/invite/abc123",
};

describe("invitation on WhatsApp", () => {
  it("greets by first name and carries the link", () => {
    const text = inviteWhatsAppText(base);
    expect(text.startsWith("Hi Rudra, Brightway Distributors has added you to FlowHRMS")).toBe(true);
    expect(text).toContain("works once, for 7 days");
    expect(text.endsWith(base.link)).toBe(true);
  });

  it("builds a wa.me link to the stored Indian mobile, with the message encoded", () => {
    const url = whatsappInviteUrl({ ...base, phone: "+919876543210" })!;
    expect(url.startsWith("https://wa.me/919876543210?text=")).toBe(true);
    expect(decodeURIComponent(url.split("?text=")[1]!)).toBe(inviteWhatsAppText(base));
  });

  it("gives no link for a number it can't be sure of", () => {
    for (const phone of [null, undefined, "", "9876543210", "+15551234567", "+911234567890", "+9198765"]) {
      expect(whatsappInviteUrl({ ...base, phone })).toBeNull();
    }
  });

  it("falls back to a neutral greeting without a name", () => {
    expect(inviteWhatsAppText({ ...base, employeeName: "  " }).startsWith("Hi there,")).toBe(true);
  });

  it("for a person with no email the number appears only inside the wa.me address, never in the message", () => {
    const url = whatsappInviteUrl({ ...base, phone: "+919876543210" })!;
    const text = inviteWhatsAppText(base);
    expect(text).not.toContain("9876543210");
    expect(text).not.toContain(".invalid");
    expect(url.match(/9876543210/g)).toHaveLength(1);
  });
});
