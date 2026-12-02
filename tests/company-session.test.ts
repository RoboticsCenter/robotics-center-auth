import { describe, expect, test } from "vitest";
import { companySessionAllowed, isCompanyEmail } from "@/lib/auth/company-session";

describe("company-session rule", () => {
  test("company domains and subdomains, not look-alikes", () => {
    for (const e of ["admin@roboticscenter.ai", "X@RoboticsCenter.AI", "chief@agent.roboticscenter.ai", "jerry@deepawareai.com"]) expect(isCompanyEmail(e)).toBe(true);
    for (const e of ["buyer@example.com", "a@notroboticscenter.ai", "a@roboticscenter.ai.evil.example", "roboticscenter.ai@gmail.com", "", null]) expect(isCompanyEmail(e)).toBe(false);
  });

  test("customers: any method, unchanged", () => {
    expect(companySessionAllowed({ email: "buyer@example.com", amr: [{ method: "password" }] })).toBe(true);
  });

  test("company: email link, code and Google pass; password, mixes and no amr fail", () => {
    const c = (amr: unknown) => companySessionAllowed({ email: "kevin@roboticscenter.ai", amr });
    expect(c([{ method: "otp" }])).toBe(true);
    expect(c([{ method: "magiclink" }])).toBe(true);
    expect(c([{ method: "oauth" }])).toBe(true);
    expect(c([{ method: "password" }])).toBe(false);
    expect(c([{ method: "oauth" }, { method: "password" }])).toBe(false);
    expect(c([{ method: "totp" }])).toBe(false);
    expect(c(undefined)).toBe(false);
    expect(c([])).toBe(false);
    expect(companySessionAllowed(null)).toBe(false);
  });
});
