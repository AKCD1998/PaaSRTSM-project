"use strict";

const TIME_ZONE = "Asia/Bangkok";
const office = "สำนักงาน เอสซี กรุ๊ป";
const purposeLabels = new Map([
  ["invoice_submission", "วางบิล (บัญชี)"],
  ["product_presentation", "เสนอสินค้า (จัดซื้อ)"],
]);

// The opt-in is scoped to one reviewed calendar. No contact fields go into the text.
function bookingDetails(config, job) {
  if (!config.detailsCalendarId || config.detailsCalendarId !== config.writeCalendarId ||
      job.calendar_id !== config.writeCalendarId || !job.company || !job.visitor_name) return null;
  const reasons = (job.purposes || []).map(key => purposeLabels.get(key)).filter(Boolean);
  const reason = reasons.join(" และ ") || "ไม่ระบุ";
  // Calendar descriptions support HTML. Keep visitor-supplied text literal.
  const plain = value => value.replace(/[<>\p{C}]/gu, " ").replace(/\s+/g, " ").trim();
  const company = plain(job.company);
  const visitor = plain(job.visitor_name);
  const description = [
    "นัดพบคุณทรงพล",
    `บริษัท · ${company}`,
    `ผู้แทน · ${visitor}`,
    `จุดประสงค์ · ${reason}`,
  ].join("\n");
  return {
    summary: [company, visitor, ...reasons].join(" · "),
    description: description.replace(/&/g, "&amp;"),
    location: office,
    visibility: "default",
  };
}
const formatBangkok = new Intl.DateTimeFormat("sv-SE", {
  timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

class CalendarProviderError extends Error {
  constructor(code, status = 0) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const midnight = (day) => `${day}T00:00:00+07:00`;
function neighboringMidnight(day, offset) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return midnight(date.toISOString().slice(0, 10));
}

function normalizeEvent(event, calendarId, from, until) {
  if (typeof event?.id !== "string" || !event.id || event.status === "cancelled") return null;
  const allDay = Boolean(event.start?.date && event.end?.date);
  let start;
  let end;
  if (allDay) {
    start = event.start.date;
    end = event.end.date;
    if (![start, end].every(day => /^\d{4}-\d{2}-\d{2}$/.test(day)) ||
        start >= end || start >= until || end <= from) return null;
  } else {
    if (![event.start?.dateTime, event.end?.dateTime].every(
      value => typeof value === "string" && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value),
    )) return null;
    const startMs = Date.parse(event.start.dateTime);
    const endMs = Date.parse(event.end.dateTime);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs ||
        startMs >= Date.parse(midnight(until)) || endMs <= Date.parse(midnight(from))) return null;
    start = formatBangkok.format(startMs).replace(" ", "T");
    end = formatBangkok.format(endMs).replace(" ", "T");
  }
  return {
    calendarId,
    id: event.id,
    uid: typeof event.iCalUID === "string" ? event.iCalUID : "",
    bookingId: event.extendedProperties?.private?.scBossBookingId,
    start,
    end,
    all_day: allDay,
    title: typeof event.summary === "string" ? event.summary.trim().slice(0, 160) || "ไม่ระบุชื่อ" : "ไม่ระบุชื่อ",
  };
}

function createBossAppointmentsGoogleClient(config, fetchImpl = global.fetch) {
  let cached;
  let refreshInFlight;
  const calendarPath = (id) => `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(id)}/events`;
  const writePath = calendarPath(config.writeCalendarId);
  const eventPath = (job) => `${writePath}/${encodeURIComponent(job.event_id)}`;
  const eventFields = "id,status,etag,start,end,summary,description,location,visibility,extendedProperties,attendeesOmitted,attendees(email,optional,resource,responseStatus,additionalGuests,comment)";
  const bookingTimes = (job) => ({
    start: { dateTime: `${job.start}:00+07:00`, timeZone: TIME_ZONE },
    end: { dateTime: `${job.end}:00+07:00`, timeZone: TIME_ZONE },
  });

  async function request(url, options) {
    try {
      const timeout = AbortSignal.timeout(5000);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      return await fetchImpl(url, { ...options, redirect: "error", signal });
    } catch {
      throw new CalendarProviderError("unavailable");
    }
  }

  async function json(response) {
    try {
      const data = await response.json();
      if (!data || typeof data !== "object") throw new Error();
      return data;
    } catch {
      throw new CalendarProviderError("invalid_response");
    }
  }

  async function refresh() {
    const response = await request("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId, client_secret: config.clientSecret,
        refresh_token: config.refreshToken, grant_type: "refresh_token",
      }),
    });
    if (!response.ok) {
      const code = [400, 401, 403].includes(response.status) ? "authorization" : "unavailable";
      throw new CalendarProviderError(code);
    }
    const data = await json(response);
    const seconds = Number(data.expires_in);
    if (typeof data.access_token !== "string" || !data.access_token || !Number.isFinite(seconds) || seconds < 1) {
      throw new CalendarProviderError("invalid_response");
    }
    cached = {
      value: data.access_token,
      until: Date.now() + Math.max(0, Math.min(seconds, 3600) - 60) * 1000,
    };
    return cached.value;
  }

  async function token() {
    if (cached?.until > Date.now()) return cached.value;
    refreshInFlight ||= refresh().finally(() => { refreshInFlight = null; });
    return refreshInFlight;
  }

  async function api(url, options = {}, retried = false) {
    const access = await token();
    const response = await request(url, {
      ...options,
      headers: { ...options.headers, Authorization: `Bearer ${access}` },
    });
    if (response.status === 401 && !retried) {
      if (cached?.value === access) cached = null;
      return api(url, options, true);
    }
    if (!response.ok) {
      const code = [401, 403].includes(response.status) ? "authorization" : "unavailable";
      throw new CalendarProviderError(code, response.status);
    }
    return response.status === 204 ? null : json(response);
  }

  return {
    async find(job) {
      try {
        return await api(`${eventPath(job)}?fields=${eventFields}`);
      } catch (error) {
        if ([404, 410].includes(error.status)) return null;
        throw error;
      }
    },

    async insert(job) {
      return api(`${writePath}?sendUpdates=none&fields=id,status,etag,extendedProperties`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: job.event_id,
          ...(bookingDetails(config, job) || { summary: "นัดพบหัวหน้า", visibility: "private" }),
          ...bookingTimes(job),
          extendedProperties: { private: { scBossBookingId: job.booking_id } },
        }),
      });
    },

    async reschedule(job, event, notifyGuest) {
      const previousStart = event.start?.dateTime;
      const changes = bookingTimes(job);
      // Upgrade legacy entries during a move only if no unexpected guests would see the details.
      if (event.visibility === "private" && event.summary === "นัดพบหัวหน้า" && !event.attendeesOmitted &&
          !event.attendees?.some(guest => !job.contact_email || guest.email?.toLowerCase() !== job.contact_email.toLowerCase())) {
        Object.assign(changes, bookingDetails(config, job));
      }
      if (Number.isFinite(Date.parse(previousStart))) {
        changes.extendedProperties = {
          private: {
            ...event.extendedProperties.private,
            scBossPreviousStart: previousStart,
            scBossMovedAt: new Date().toISOString(),
          },
        };
      }
      return api(`${eventPath(job)}?sendUpdates=${notifyGuest ? "all" : "none"}`, {
        method: "PATCH", headers: { "Content-Type": "application/json", "If-Match": event.etag },
        body: JSON.stringify(changes),
      });
    },

    async invite(job, event) {
      return api(`${eventPath(job)}?sendUpdates=all`, {
        method: "PATCH", headers: { "Content-Type": "application/json", "If-Match": event.etag },
        body: JSON.stringify({
          location: office,
          attendees: [...(event.attendees ?? []), { email: job.contact_email }],
          guestsCanInviteOthers: false,
          guestsCanSeeOtherGuests: false,
        }),
      });
    },

    async remove(job, etag, notifyGuests) {
      try {
        await api(`${eventPath(job)}?sendUpdates=${notifyGuests ? "all" : "none"}`, {
          method: "DELETE", headers: { "If-Match": etag },
        });
      } catch (error) {
        if (![404, 410].includes(error.status)) throw error;
      }
    },

    async assertWritable() {
      const result = await api(`${writePath}?maxResults=1&fields=accessRole`);
      if (!["owner", "writer"].includes(result?.accessRole)) throw new CalendarProviderError("authorization");
    },

    async list(calendarId, from, until, signal) {
      if (!config.readCalendarIds.includes(calendarId)) throw new CalendarProviderError("calendar_not_allowed");
      const query = new URLSearchParams({
        timeMin: neighboringMidnight(from, -1), timeMax: neighboringMidnight(until, 1),
        timeZone: TIME_ZONE, singleEvents: "true", showDeleted: "false", maxResults: "250",
        fields: "nextPageToken,items(id,iCalUID,status,summary,start,end,extendedProperties)",
      });
      const events = [];
      for (let page = 0; page < 5; page += 1) {
        const data = await api(`${calendarPath(calendarId)}?${query}`, { signal });
        if (!data || (data.items !== undefined && !Array.isArray(data.items))) {
          throw new CalendarProviderError("invalid_response");
        }
        for (const item of data.items || []) {
          const event = normalizeEvent(item, calendarId, from, until);
          if (event) events.push(event);
        }
        if (!data.nextPageToken) return events;
        query.set("pageToken", data.nextPageToken);
      }
      throw new CalendarProviderError("range_too_large");
    },
  };
}

module.exports = { CalendarProviderError, createBossAppointmentsGoogleClient, bookingDetails };
