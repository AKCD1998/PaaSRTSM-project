"use strict";

const assert = require("node:assert/strict");

function calendarFixture({ date, until }) {
  const writeCalendar = "booking-fixture@example.test";
  const readCalendar = "read-fixture@example.test";
  const events = new Map();
  const fixture = {
    writeCalendar, readCalendar, events, hiddenEvents: new Set(), calls: 0, tokenRefreshes: 0,
    inserts: 0, deletes: 0, invites: 0, moves: 0, cancellations: 0, providerStatus: 0,
    failAfterInsert: false, failAfterInvite: false, failAfterMove: false, paged: false,
  };
  const send = (payload, status = 200) => Response.json(payload, { status });
  let insertion;

  fixture.holdInsert = () => {
    let notify;
    let release;
    const started = new Promise(resolve => { notify = resolve; });
    const done = new Promise(resolve => { release = resolve; });
    insertion = { notify, done };
    return { started, release };
  };

  fixture.fetch = async (address, options) => {
    fixture.calls += 1;
    const url = new URL(address);
    if (url.origin === "https://oauth2.googleapis.com") {
      assert.equal(url.pathname, "/token");
      assert.equal(options.body.get("grant_type"), "refresh_token");
      fixture.tokenRefreshes += 1;
      return send({ access_token: "fixture-access", expires_in: 3600 });
    }
    assert.equal(url.origin, "https://www.googleapis.com");
    assert.equal(options.headers.Authorization, "Bearer fixture-access");
    const [, calendar, id] = url.pathname.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/) || [];
    const calendarId = decodeURIComponent(calendar || "");
    assert.ok([readCalendar, writeCalendar].includes(calendarId));
    if (fixture.providerStatus) return send({ error: "fixture provider message" }, fixture.providerStatus);
    if (options.method === "POST") {
      assert.equal(calendarId, writeCalendar);
      const event = JSON.parse(options.body);
      if (events.has(event.id)) return send({}, 409);
      if (insertion) {
        insertion.notify();
        await insertion.done;
        insertion = null;
      }
      const saved = { ...event, status: "confirmed", etag: '"owned"' };
      events.set(event.id, saved);
      fixture.inserts += 1;
      if (fixture.failAfterInsert) {
        fixture.failAfterInsert = false;
        throw new Error("lost fixture response");
      }
      return send(saved);
    }
    if (options.method === "PATCH") {
      const event = events.get(id);
      assert.equal(calendarId, writeCalendar);
      assert.equal(options.headers["If-Match"], event.etag);
      const changes = JSON.parse(options.body);
      if (changes.start) {
        const expected = ["end", "extendedProperties", "start"];
        if (changes.visibility === "default") expected.push("summary", "description", "location", "visibility");
        assert.deepEqual(Object.keys(changes).sort(), expected.sort());
        const metadata = changes.extendedProperties.private;
        assert.equal(metadata.scBossBookingId, event.extendedProperties.private.scBossBookingId);
        assert.equal(metadata.scBossPreviousStart, event.start.dateTime);
        assert.ok(Number.isFinite(Date.parse(metadata.scBossMovedAt)));
        assert.equal(url.searchParams.get("sendUpdates"), event.attendees?.length && !fixture.unexpectedGuest ? "all" : "none");
        const updated = { ...event, ...changes, etag: '"moved"' };
        events.set(id, updated);
        fixture.moves += 1;
        if (fixture.failAfterMove) {
          fixture.failAfterMove = false;
          throw new Error("lost reschedule response");
        }
        return send(updated);
      }
      assert.equal(url.searchParams.get("sendUpdates"), "all");
      const updated = { ...event, ...changes, etag: '"invited"' };
      events.set(id, updated);
      fixture.invites += 1;
      if (fixture.failAfterInvite) {
        fixture.failAfterInvite = false;
        throw new Error("lost invitation response");
      }
      return send(updated);
    }
    if (options.method === "DELETE") {
      assert.equal(calendarId, writeCalendar);
      assert.equal(options.headers["If-Match"], events.get(id)?.etag);
      if (url.searchParams.get("sendUpdates") === "all") fixture.cancellations += 1;
      if (events.delete(id)) fixture.deletes += 1;
      return new Response(null, { status: 204 });
    }
    if (id) return events.has(id) && !fixture.hiddenEvents.has(id) ? send(events.get(id)) : send({}, 404);
    if (url.searchParams.get("fields") === "accessRole") return send({ accessRole: "writer" });
    assert.equal(url.searchParams.get("singleEvents"), "true");
    assert.equal(url.searchParams.get("timeZone"), "Asia/Bangkok");
    if (calendarId === writeCalendar) return send({ items: [...events.values()] });

    if (!url.searchParams.has("pageToken")) {
      return send({
        nextPageToken: "fixture-page-two",
        items: [{ id: "allday", summary: "Fixture all day", start: { date }, end: { date: until } }],
      });
    }
    fixture.paged = true;
    return send({
      items: [
        {
          id: "repeat", iCalUID: "fixture-recurrence", summary: "Fixture UTC event",
          start: { dateTime: `${date}T02:00:00Z` }, end: { dateTime: `${date}T02:30:00Z` },
        },
        { id: "excluded", summary: "Outside range", start: { date: until }, end: { date: "2099-01-01" } },
      ],
    });
  };
  return fixture;
}

module.exports = { calendarFixture };
