"use strict";

const appointmentsUrl = "https://liff.line.me/2013130047-HyBtPDi5/?view=appointments";
const wordmarkUrl = "https://sc-boss-appointments.onrender.com/assets/scappo-wordmark-v1.png";
const blue = "#2511CB";
const ink = "#182035";
const muted = "#4B5670";
const white = "#FFFFFF";
const thaiDay = new Intl.DateTimeFormat("th-TH", { dateStyle: "full", timeZone: "Asia/Bangkok" });

function lineText(text, size, color, weight = "regular") {
  return { type: "text", text, size, color, weight, wrap: true };
}

function appointmentMessage(kind, { date, start, end }, purpose) {
  const canceled = kind === "canceled";
  const status = canceled ? "ยกเลิกนัดแล้ว" : "ยืนยันนัดหมายแล้ว";
  const day = thaiDay.format(new Date(`${date}T12:00:00+07:00`));
  const time = `${start}–${end} น.`;
  const header = canceled ? "#A31936" : blue;

  return {
    type: "flex",
    altText: `${status} · พบคุณทรงพล · ${day} ${time} (เวลาไทย)`,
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
            contents: [lineText("นัดพบคุณทรงพล", "lg", ink, "bold"), lineText("สำนักงาน เอสซี กรุ๊ป", "sm", muted)],
          },
          { type: "separator", color: "#E5E8F4" },
          {
            type: "box", layout: "vertical", spacing: "xs",
            contents: [lineText(day, "sm", ink, "bold"), lineText(`${time} (เวลาไทย)`, "lg", blue, "bold")],
          },
          ...(purpose ? [lineText(purpose, "sm", muted)] : []),
          ...(!canceled ? [lineText("หากมีการเปลี่ยนแปลงหรือยกเลิก เราจะแจ้งให้ทราบอีกครั้งทาง LINE", "xs", muted)] : []),
        ],
      },
      footer: {
        type: "box", layout: "vertical", paddingAll: "20px", paddingTop: "0px",
        contents: [{
          type: "button", style: "primary", color: blue, height: "sm",
          action: { type: "uri", label: "นัดหมายของฉัน", uri: canceled ? appointmentsUrl + "&filter=history" : appointmentsUrl },
        }],
      },
    },
  };
}

module.exports = { appointmentMessage };
