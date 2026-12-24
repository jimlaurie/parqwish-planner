import { generateRandomKey } from "../sync/crypto";
import { inviteUrl, memberFamily, memberLabel, memberList, openInvite, parseInviteLink, sealInvite, type TripMembers } from "../trip-invites";

const link = { tripId: "trip_abc-1", inviteId: "Inv123", secret: "a-b_c9" };

describe("invite links", () => {
  it("come back as they went out, also from inside a message", () => {
    expect(inviteUrl(link)).toBe("https://app.parqwish.com/join#trip=trip_abc-1&invite=Inv123&secret=a-b_c9");
    expect(parseInviteLink(inviteUrl(link))).toEqual(link);
    expect(parseInviteLink(`Join "Spring" on ParQwish\n${inviteUrl(link)}. See you there`)).toEqual(link);
  });

  it("read the sign-in email's version of the link, with its own query", () => {
    expect(parseInviteLink("https://app.parqwish.com/join?apiKey=x&mode=signIn#trip=t&invite=i&secret=s")).toEqual({ tripId: "t", inviteId: "i", secret: "s" });
  });

  it("refuse one with a part missing, a path for an id, or bad encoding", () => {
    for (const bad of [null, "", "https://app.parqwish.com/join", "https://app.parqwish.com/join#trip=t&invite=i",
      "https://app.parqwish.com/join#trip=a%2Fb&invite=i&secret=s", "https://app.parqwish.com/join#trip=%E0%A4%A&invite=i&secret=s"]) {
      expect(parseInviteLink(bad)).toBeNull();
    }
  });
});

describe("the secret", () => {
  it("opens the trip's key, survives the link, and no other secret does", async () => {
    const key = generateRandomKey();
    const sealed = await sealInvite(key);
    const sent = parseInviteLink(inviteUrl({ ...link, secret: sealed.secret }))!;
    expect(await openInvite(sealed.wrappedKey, sent.secret)).toEqual(key);
    expect(await openInvite(sealed.wrappedKey, "wrong")).toBeNull();
  });
});

describe("members", () => {
  const members: TripMembers = {
    late: { role: "viewer", joinedAt: "2026-12-03", displayName: "Sam" },
    own: { role: "owner", joinedAt: "2026-12-09" },
    early: { role: "editor", joinedAt: "2026-12-01", household: "own" },
  };

  it("list the owner first, then as they joined", () => {
    expect(memberList(members).map(([uid]) => uid)).toEqual(["own", "early", "late"]);
  });

  it("are named, or by the end of their id", () => {
    expect([memberLabel(members, "own", "own"), memberLabel(members, "late", "own"), memberLabel(members, "early", "own")]).toEqual(["You", "Sam", "…early"]);
  });

  it("have a family: their own, or the one they were put in", () => {
    expect(memberFamily(members, "early", "own")).toEqual({
      value: "own", with: ["You"],
      options: [{ value: "", label: "Own family" }, { value: "own", label: "Same family as You" }, { value: "late", label: "Same family as Sam" }],
    });
    expect(memberFamily(members, "own", "own")).toMatchObject({ value: "", with: ["…early"] });
  });
});
