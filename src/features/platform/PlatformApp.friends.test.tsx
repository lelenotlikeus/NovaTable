import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { FriendSnapshot, UserProfile } from "../../domain/platform/types";
import { remoteApi } from "../../infrastructure/remoteApi";
import { PlatformApp } from "./PlatformApp";

vi.mock("../../infrastructure/remoteApi", () => ({ remoteApi: vi.fn(), remoteApiEnabled: true }));

it("finds a username and shows sent and accepted requests in the appropriate list", async () => {
  const user: UserProfile = { id: "pilot", username: "pilot", displayName: "Pilot", avatar: "PI", presence: "online" };
  const robin = { ...user, id: "robin", username: "robin", displayName: "Robin", avatar: "RO" };
  const sam = { ...user, id: "sam", username: "sam", displayName: "Sam", avatar: "SA" };
  let social: FriendSnapshot = { friends: [], sent: [], requests: [{ user: sam, friendship: { id: "request-1", fromId: "sam", toId: "pilot", status: "pending" } }] };
  vi.mocked(remoteApi).mockImplementation(async (path, init) => {
    if (path === "/users/robin") return robin as never;
    if (path === "/friends" && init?.method === "POST") social = { ...social, sent: [robin] };
    if (path === "/friends/request-1") social = { ...social, requests: [], friends: [sam] };
    return (path.startsWith("/friends") ? social : []) as never;
  });
  render(<PlatformApp user={user} onLogout={() => {}} onUserUpdated={() => {}} onStartGame={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /^Friends$/ }));
  const finder = within(screen.getByRole("region", { name: "Add a friend" }));
  const username = finder.getByRole("textbox", { name: "NovaTable username" });
  expect(finder.getByRole("button", { name: "Find player" })).toBeDisabled();
  fireEvent.change(username, { target: { value: " @Robin " } });
  fireEvent.click(finder.getByRole("button", { name: "Find player" }));
  fireEvent.click(await finder.findByRole("button", { name: "Send friend request" }));
  expect(await finder.findByRole("status")).toHaveTextContent("Request sent to @robin");
  expect(finder.queryByRole("button", { name: "Send friend request" })).not.toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "Sent requests" })).getByText("Awaiting response")).toBeVisible();
  expect(remoteApi).toHaveBeenCalledWith("/friends", { method: "POST", body: JSON.stringify({ toId: "robin" }) });
  fireEvent.click(screen.getByRole("button", { name: "Accept request from @sam" }));
  const accepted = within(screen.getByRole("region", { name: "Your friends" }));
  expect(await accepted.findByRole("button", { name: "@sam" })).toBeVisible();
  expect(within(screen.getByRole("region", { name: "Incoming requests" })).getByText("No incoming requests.")).toBeVisible();
  expect(remoteApi).toHaveBeenCalledWith("/friends/request-1", { method: "POST", body: JSON.stringify({ accept: true }) });
});
