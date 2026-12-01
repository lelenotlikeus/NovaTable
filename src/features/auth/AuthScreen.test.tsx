import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { remoteApi } from "../../infrastructure/remoteApi";
import { AuthScreen } from "./AuthScreen";

vi.mock("../../infrastructure/remoteApi", () => ({ remoteApi: vi.fn(), remoteApiEnabled: true }));

it("requests a recovery code, shows a rejected code and returns to sign-in after a reset", async () => {
  const authenticate = vi.fn();
  vi.mocked(remoteApi)
    .mockResolvedValueOnce({ ok: true })
    .mockRejectedValueOnce(new Error("The reset code is invalid or has expired."))
    .mockResolvedValueOnce({ ok: true });
  render(<AuthScreen onAuthenticated={authenticate} />);
  fireEvent.change(screen.getByLabelText("Email or username"), { target: { value: "mage@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
  expect(screen.getByLabelText("Account email")).toHaveValue("mage@example.com");
  expect(screen.getByLabelText("Account email")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Send reset code" }));
  expect(await screen.findByRole("status")).toHaveTextContent("If a NovaTable account uses that email");
  expect(remoteApi).toHaveBeenNthCalledWith(1, "/password-reset/request", { method: "POST", body: JSON.stringify({ email: "mage@example.com" }) });
  expect(screen.getByLabelText("Reset code")).toHaveFocus();
  fireEvent.change(screen.getByLabelText("Reset code"), { target: { value: "0123456789abcdef" } });
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: "new-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("invalid or has expired");
  fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Password updated");
  expect(screen.getByLabelText("Email or username")).toHaveValue("mage@example.com");
  expect(screen.getByLabelText("Password")).toHaveValue("");
  expect(authenticate).not.toHaveBeenCalled();
  expect(remoteApi).toHaveBeenNthCalledWith(3, "/password-reset/confirm", {
    method: "POST", body: JSON.stringify({ email: "mage@example.com", code: "0123456789ABCDEF", newPassword: "new-password" })
  });
});
