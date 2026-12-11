import { describe, expect, it } from "vitest";
import { actorLabel } from "./history";

describe("actorLabel", () => {
  const owner = "owner-id";
  const someoneElse = "staff-id";

  it("says Accounts when someone else confirms the payment", () => {
    expect(actorLabel("payment_confirm", someoneElse, owner, owner)).toBe("Accounts");
  });

  it("says CEO when someone else approves, sends back or marks paid", () => {
    for (const action of ["review_start", "approve", "reject", "mark_paid"]) {
      expect(actorLabel(action, someoneElse, owner, owner)).toBe("CEO");
    }
  });

  it("says You for the viewer's own actions, even a payment confirmation", () => {
    expect(actorLabel("submit", owner, owner, owner)).toBe("You");
    expect(actorLabel("payment_confirm", owner, owner, owner)).toBe("You");
  });

  it("says Employee when another viewer sees the owner's action", () => {
    expect(actorLabel("submit", owner, someoneElse, owner)).toBe("Employee");
  });

  it("says System when no person did it", () => {
    expect(actorLabel("create", null, owner, owner)).toBe("System");
  });
});
