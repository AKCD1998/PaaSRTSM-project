"use strict";

const appointmentsUrl = "https://liff.line.me/2013130047-HyBtPDi5/?view=appointments";
const ownerPage = "https://paasrtsm-project.onrender.com/boss-appointments/owner/";
const wordmarkUrl = "https://sc-boss-appointments.onrender.com/assets/scappo-wordmark-v1.png";
const blue = "#2511CB";
const ink = "#182035";
const muted = "#4B5670";
const white = "#FFFFFF";
const thaiDay = new Intl.DateTimeFormat("th-TH", { dateStyle: "full", timeZone: "Asia/Bangkok" });

function lineText(text, size, color, weight = "regular") {
  return { type: "text", text, size, color, weight, wrap: true };
}

function representativeTitle(purposes = []) {
  const accounting = purposes.includes("invoice_submission");
  const purchasing = purposes.includes("product_presentation");
  if (accounting && purchasing) return "นัดพบฝ่ายจัดซื้อและบัญชี";
  if (purchasing) return "นัดพบฝ่ายจัดซื้อ";
  if (accounting) return "นัดพบฝ่ายบัญชี";
  return "นัดหมายกับเอสซี กรุ๊ป";
}

function appointmentMessage(kind, details, purpose, internal = false) {
  const { date, start, end, name, company, booking_id: bookingId } = details;
  const canceled = kind === "canceled";
  const rescheduled = kind === "rescheduled";
  const status = canceled ? "ยกเลิกนัดแล้ว" : rescheduled ? "เลื่อนนัดแล้ว" : internal ? "มีนัดใหม่" : "ยืนยันนัดหมายแล้ว";
  const day = thaiDay.format(new Date(`${date}T12:00:00+07:00`));
  const time = `${start}–${end} น.`;
  const header = canceled ? "#A31936" : blue;
  const subject = internal ? `${name} · ${company}` : representativeTitle(details.purposes);
  const action = internal ? {
    type: "uri", label: canceled ? "ดูตารางนัด" : "ดูนัดนี้",
    uri: `${ownerPage}#today?${new URLSearchParams({ date, ...(!canceled && { booking: bookingId }) })}`,
  } : {
    type: "uri", label: "นัดหมายของฉัน", uri: canceled ? appointmentsUrl + "&filter=history" : appointmentsUrl,
  };

  return {
    type: "flex",
    altText: `${status} · ${internal ? "" : `${subject} · `}${day} ${time} (เวลาไทย)`,
    contents: {
      type: "bubble",
      size: "mega",
      styles: {
        header: { backgroundColor: header },
        body: { backgroundColor: white },
        footer: { backgroundColor: white },
      },
      header: {
        type: "box", layout: "vertical", paddingAll: "20px", spacing: "sm",
        contents: [
          { type: "image", url: wordmarkUrl, size: "116px", aspectRatio: "5:1", align: "start" },
          lineText(status, "xl", white, "bold"),
        ],
      },
      body: {
        type: "box", layout: "vertical", paddingAll: "20px", spacing: "md",
        contents: [
          {
            type: "box", layout: "vertical", spacing: "xs",
            contents: [lineText(subject, "lg", ink, "bold"), lineText("สำนักงาน เอสซี กรุ๊ป", "sm", muted)],
          },
          { type: "separator", color: "#E5E8F4" },
          ...(rescheduled ? [
            lineText(`เดิม ${thaiDay.format(new Date(`${details.previous_date}T12:00:00+07:00`))} เวลา ${details.previous_time}–${details.previous_end} น.`, "xs", muted),
          ] : []),
          {
            type: "box", layout: "vertical", spacing: "xs",
            contents: [lineText(rescheduled ? `นัดใหม่ ${day}` : day, "sm", ink, "bold"), lineText(`${time} (เวลาไทย)`, "lg", blue, "bold")],
          },
          ...(purpose ? [lineText(purpose, "sm", muted)] : []),
          ...(!canceled && !internal ? [lineText("หากมีการเปลี่ยนแปลงหรือยกเลิก เราจะแจ้งให้ทราบอีกครั้งทาง LINE", "xs", muted)] : []),
        ],
      },
      footer: {
        type: "box", layout: "vertical", paddingAll: "20px", paddingTop: "0px",
        contents: [{
          type: "button", style: "primary", color: blue, height: "sm",
          action,
        }],
      },
    },
  };
}

module.exports = { appointmentMessage, ownerPage };
