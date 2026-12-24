// Trip invites open in Pal on an iPhone that has it, and here everywhere else.
// Apple's servers read public/.well-known/apple-app-site-association from
// app.parqwish.com, so it has to be deployed, as JSON, and to name /join.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { inviteUrl, parseInviteLink } from "../../shared/trip-invites";

const FILE = ".well-known/apple-app-site-association";

test("Pal's universal link covers the Join page, but not an email sign-in coming back to it", () => {
  const { applinks } = JSON.parse(readFileSync(`public/${FILE}`, "utf8"));
  expect(applinks.details[0].appIDs).toEqual(["B9C6BKB2UY.com.parqwish.pal"]);
  const [signIn, join] = applinks.details[0].components;
  expect(signIn).toMatchObject({ "/": "/join*", "?": { oobCode: "?*" }, exclude: true });
  expect(join["/"]).toBe("/join");
  expect(new URL(inviteUrl({ tripId: "t", inviteId: "i", secret: "s" })).pathname).toBe("/join");
});

test("Hosting deploys that file, as JSON", () => {
  const { hosting } = JSON.parse(readFileSync("firebase.json", "utf8"));
  expect(hosting.ignore).not.toContain("**/.*");
  const headers = hosting.headers.find((h: { source: string }) => h.source === `/${FILE}`).headers;
  expect(headers).toContainEqual({ key: "Content-Type", value: "application/json" });
});

test("an invite link gives back what went into it", () => {
  const link = { tripId: "trip_1_ab", inviteId: "Ab12", secret: "x-_9" };
  expect(parseInviteLink(inviteUrl(link, "http://localhost:3000"))).toEqual(link);
});
