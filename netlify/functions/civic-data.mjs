const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "public, max-age=300, s-maxage=900",
};

const SOURCE_CONFIG = {
  seattle: {
    apiClient: "seattle",
    jurisdiction: "Seattle",
    sourceName: "Seattle City Council Legistar",
    sourceUrl: "https://seattle.legistar.com/Legislation.aspx",
    detailHost: "https://seattle.legistar.com",
  },
  king: {
    apiClient: "kingcounty",
    jurisdiction: "King County",
    sourceName: "King County LegiSearch",
    sourceUrl: "https://mkcclegisearch.kingcounty.gov/Legislation.aspx",
    detailHost: "https://mkcclegisearch.kingcounty.gov",
  },
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function clampDays(value) {
  const parsed = Number.parseInt(value, 10);
  return [14, 30, 60, 90, 180, 365].includes(parsed) ? parsed : 180;
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(date, days) {
  const copy = new Date(date);
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

function startOfBiennium(date = new Date()) {
  const year = date.getUTCFullYear();
  const start = year % 2 === 0 ? year - 1 : year;
  return `${start}-${String(start + 1).slice(-2)}`;
}

function decodeXml(value = "") {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

function xmlBlocks(xml, tag) {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `<(?:\\w+:)?${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:\\w+:)?${escaped}>`,
    "gi",
  );
  return Array.from(xml.matchAll(pattern), (match) => match[1]);
}

function xmlText(xml, tag) {
  return decodeXml(xmlBlocks(xml, tag)[0] || "");
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: { accept: "text/xml, application/xml, text/plain" },
    signal: AbortSignal.timeout(8500),
  });
  if (!response.ok) {
    throw new Error(`Official source returned ${response.status}.`);
  }
  return response.text();
}

async function fetchJson(url, headers = {}) {
  const response = await fetch(url, {
    headers: { accept: "application/json", ...headers },
    signal: AbortSignal.timeout(8500),
  });
  if (!response.ok) {
    throw new Error(`Official source returned ${response.status}.`);
  }
  return response.json();
}

function classifyText(text = "") {
  if (
    /governor signed|became (public|private) law|chapter \d|\bC \d+ L \d{2}\b|enacted|adopted|approved by council/i.test(
      text,
    )
  ) {
    return "passed";
  }
  return "active";
}

function normalizeDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function billNumberFromId(billId = "") {
  const match = billId.match(/\d{4}/);
  return match ? match[0] : "";
}

function waBillUrl(billId, biennium) {
  const number = billNumberFromId(billId);
  const year = biennium.split("-")[0];
  return `https://app.leg.wa.gov/billsummary?BillNumber=${encodeURIComponent(number)}&Year=${encodeURIComponent(year)}`;
}

function pickActiveLegislation(xml, billId) {
  const versions = xmlBlocks(xml, "Legislation");
  const exact = versions.find(
    (block) => xmlText(xmlBlocks(block, "CurrentStatus")[0] || "", "BillId") === billId,
  );
  const active = versions.find((block) => xmlText(block, "Active").toLowerCase() === "true");
  return exact || active || versions[versions.length - 1] || "";
}

async function fetchWaDetails(statusRows, biennium) {
  const detailRows = await Promise.all(
    statusRows.map(async (status) => {
      const billNumber = billNumberFromId(status.billId);
      if (!billNumber) return null;

      const params = new URLSearchParams({ biennium, billNumber });
      const detailXml = await fetchText(
        `https://wslwebservices.leg.wa.gov/LegislationService.asmx/GetLegislation?${params}`,
      );
      const detail = pickActiveLegislation(detailXml, status.billId);
      const title =
        xmlText(detail, "ShortDescription") ||
        xmlText(detail, "LegalTitle") ||
        "Official bill record";
      const summary = xmlText(detail, "LongDescription") || xmlText(detail, "LegalTitle");
      const officialStatus =
        xmlText(xmlBlocks(detail, "CurrentStatus")[0] || "", "Status") || status.status;

      return {
        id: `wa-${biennium}-${status.billId.replace(/\s+/g, "-").toLowerCase()}`,
        source: "wa",
        jurisdiction: "Washington State",
        identifier: status.billId,
        title,
        summary,
        status: officialStatus || "Recent legislative action",
        bucket: classifyText(`${officialStatus} ${status.historyLine}`),
        date: status.actionDate,
        dateLabel: "Latest action",
        type: "Bill",
        body: xmlText(detail, "OriginalAgency"),
        sponsor: xmlText(detail, "Sponsor"),
        officialUrl: waBillUrl(status.billId, biennium),
        sourceName: "Washington State Legislature",
        sourceUrl: "https://leg.wa.gov/bills-meetings-and-session/bills",
        evidence: "Official legislative feed",
        lastModified: status.actionDate,
      };
    }),
  );
  return detailRows.filter(Boolean);
}

async function fetchWaHearings(now, horizonDays) {
  const params = new URLSearchParams({
    beginDate: isoDate(now),
    endDate: isoDate(addDays(now, Math.min(horizonDays, 90))),
  });
  const meetingsXml = await fetchText(
    `https://wslwebservices.leg.wa.gov/CommitteeMeetingService.asmx/GetCommitteeMeetings?${params}`,
  );
  const meetings = xmlBlocks(meetingsXml, "CommitteeMeeting")
    .map((block) => ({
      agendaId: xmlText(block, "AgendaId"),
      agency: xmlText(block, "Agency"),
      date: normalizeDate(xmlText(block, "Date")),
      cancelled: xmlText(block, "Cancelled").toLowerCase() === "true",
      room: xmlText(block, "Room"),
      building: xmlText(block, "Building"),
      city: xmlText(block, "City"),
      notes: xmlText(block, "Notes"),
      committees: xmlBlocks(xmlBlocks(block, "Committees")[0] || "", "Committee")
        .map((committee) => xmlText(committee, "LongName") || xmlText(committee, "Name"))
        .filter(Boolean),
    }))
    .filter((meeting) => meeting.agendaId && meeting.date)
    .slice(0, 16);

  const rows = await Promise.all(
    meetings.map(async (meeting) => {
      const itemXml = await fetchText(
        `https://wslwebservices.leg.wa.gov/CommitteeMeetingService.asmx/GetCommitteeMeetingItems?agendaId=${encodeURIComponent(meeting.agendaId)}`,
      );
      return xmlBlocks(itemXml, "CommitteeMeetingItem").flatMap((item) => {
        const billId = xmlText(item, "BillId");
        const description =
          xmlText(item, "ItemDescription") || xmlText(item, "HearingTypeDescription");
        const biennium = xmlText(item, "Biennium") || startOfBiennium(now);
        const hearingType = xmlText(item, "HearingType") || "";
        const hearingDescription = xmlText(item, "HearingTypeDescription") || "";
        if (!billId && !/public|work/i.test(`${hearingType} ${hearingDescription}`)) {
          return [];
        }
        return [{
          id: `wa-hearing-${meeting.agendaId}-${billId || xmlText(item, "Order")}`,
          source: "wa",
          jurisdiction: "Washington State",
          identifier: billId || `Agenda ${meeting.agendaId}`,
          title: description || "Scheduled committee item",
          summary: meeting.notes,
          status: meeting.cancelled
            ? "Meeting cancelled"
            : xmlText(item, "HearingTypeDescription") || "Scheduled hearing",
          bucket: "upcoming",
          date: meeting.date,
          dateLabel: meeting.cancelled ? "Cancelled meeting" : "Scheduled meeting",
          type: hearingType || "Committee hearing",
          body: meeting.committees.join(", ") || meeting.agency,
          sponsor: "",
          officialUrl: billId
            ? waBillUrl(billId, biennium)
            : "https://leg.wa.gov/bills-meetings-and-session/committees/committee-schedules-agendas-and-documents/",
          sourceName: "Washington State Legislature",
          sourceUrl:
            "https://leg.wa.gov/bills-meetings-and-session/committees/committee-schedules-agendas-and-documents/",
          evidence: "Official committee schedule",
          lastModified: meeting.date,
          location: [meeting.building, meeting.room, meeting.city].filter(Boolean).join(" · "),
        }];
      });
    }),
  );
  return rows.flat().slice(0, 40);
}

async function getWashington(days) {
  const now = new Date();
  const biennium = startOfBiennium(now);
  const params = new URLSearchParams({
    biennium,
    beginDate: isoDate(addDays(now, -days)),
    endDate: isoDate(addDays(now, 1)),
  });
  const statusXml = await fetchText(
    `https://wslwebservices.leg.wa.gov/LegislationService.asmx/GetLegislativeStatusChangesByDateRange?${params}`,
  );
  const allStatuses = xmlBlocks(statusXml, "LegislativeStatus")
    .map((block) => ({
      billId: xmlText(block, "BillId"),
      historyLine: xmlText(block, "HistoryLine"),
      actionDate: normalizeDate(xmlText(block, "ActionDate")),
      status: xmlText(block, "Status"),
    }))
    .filter((row) => row.billId && row.actionDate)
    .sort((a, b) => new Date(b.actionDate) - new Date(a.actionDate));

  const seen = new Set();
  const recent = allStatuses
    .filter((row) => {
      if (seen.has(row.billId)) return false;
      seen.add(row.billId);
      return true;
    })
    .slice(0, 18);

  const [actions, hearings] = await Promise.all([
    fetchWaDetails(recent, biennium),
    fetchWaHearings(now, days),
  ]);

  return {
    source: "wa",
    sourceName: "Washington State Legislature",
    sourceUrl: "https://leg.wa.gov/bills-meetings-and-session/bills",
    fetchedAt: new Date().toISOString(),
    items: [...hearings, ...actions],
  };
}

function legistarBucket(matter, now) {
  const agendaDate = matter.MatterAgendaDate ? new Date(matter.MatterAgendaDate) : null;
  if (agendaDate && agendaDate >= now && !matter.MatterPassedDate && !matter.MatterEnactmentDate) {
    return "upcoming";
  }
  if (matter.MatterPassedDate || matter.MatterEnactmentDate) {
    return "passed";
  }
  return "active";
}

function legistarDate(matter, bucket) {
  if (bucket === "upcoming") {
    return { value: matter.MatterAgendaDate, label: "Scheduled agenda" };
  }
  if (matter.MatterEnactmentDate) {
    return { value: matter.MatterEnactmentDate, label: "Enacted" };
  }
  if (matter.MatterPassedDate) {
    return { value: matter.MatterPassedDate, label: "Passed" };
  }
  return {
    value: matter.MatterLastModifiedUtc || matter.MatterIntroDate,
    label: "Last changed",
  };
}

async function getLegistar(source, days) {
  const config = SOURCE_CONFIG[source];
  const now = new Date();
  const since = addDays(now, -days);
  const endpoint = new URL(`https://webapi.legistar.com/v1/${config.apiClient}/Matters`);
  endpoint.searchParams.set("$top", "160");
  endpoint.searchParams.set("$orderby", "MatterLastModifiedUtc desc");
  const matters = await fetchJson(endpoint);

  const items = matters
    .filter((matter) => !matter.MatterRestrictViewViaWeb)
    .map((matter) => {
      const bucket = legistarBucket(matter, now);
      const displayDate = legistarDate(matter, bucket);
      const normalizedDate = normalizeDate(displayDate.value);
      if (!normalizedDate) return null;
      const date = new Date(normalizedDate);
      const futureLimit = addDays(now, Math.min(days, 90));
      if (bucket === "upcoming" && date > futureLimit) return null;
      if (bucket !== "upcoming" && date < since) return null;

      return {
        id: `${source}-${matter.MatterId}`,
        source,
        jurisdiction: config.jurisdiction,
        identifier: matter.MatterFile || matter.MatterName || `Record ${matter.MatterId}`,
        title: matter.MatterTitle || "Official legislative record",
        summary: "",
        status: matter.MatterStatusName || "Status not supplied",
        bucket,
        date: normalizedDate,
        dateLabel: displayDate.label,
        type: matter.MatterTypeName || "Legislation",
        body: matter.MatterBodyName || "",
        sponsor: "",
        officialUrl: `${config.detailHost}/LegislationDetail.aspx?ID=${matter.MatterId}&GUID=${encodeURIComponent(matter.MatterGuid || "")}&Options=&Search=`,
        sourceName: config.sourceName,
        sourceUrl: config.sourceUrl,
        evidence: "Official Legistar feed",
        lastModified: normalizeDate(matter.MatterLastModifiedUtc),
      };
    })
    .filter(Boolean)
    .slice(0, 80);

  return {
    source,
    sourceName: config.sourceName,
    sourceUrl: config.sourceUrl,
    fetchedAt: new Date().toISOString(),
    items,
  };
}

function congressTypeSlug(type = "") {
  const slugs = {
    hr: "house-bill",
    s: "senate-bill",
    hjres: "house-joint-resolution",
    sjres: "senate-joint-resolution",
    hconres: "house-concurrent-resolution",
    sconres: "senate-concurrent-resolution",
    hres: "house-resolution",
    sres: "senate-resolution",
  };
  return slugs[type.toLowerCase()] || "bill";
}

async function getCongress(days) {
  const apiKey = Netlify.env.get("CONGRESS_API_KEY");
  if (!apiKey) {
    return {
      source: "congress",
      sourceName: "Congress.gov",
      sourceUrl: "https://www.congress.gov/",
      fetchedAt: new Date().toISOString(),
      needsKey: true,
      message: "Add CONGRESS_API_KEY in Netlify to enable federal bills.",
      items: [],
    };
  }

  const endpoint = new URL("https://api.congress.gov/v3/bill");
  endpoint.searchParams.set("format", "json");
  endpoint.searchParams.set("limit", "100");
  endpoint.searchParams.set("sort", "updateDate desc");
  endpoint.searchParams.set("api_key", apiKey);
  const data = await fetchJson(endpoint);
  const since = addDays(new Date(), -days);

  const items = (data.bills || [])
    .map((bill) => {
      const latestAction = bill.latestAction || {};
      const actionDate = normalizeDate(latestAction.actionDate || bill.updateDate);
      if (!actionDate || new Date(actionDate) < since) return null;
      const type = String(bill.type || "").toLowerCase();
      return {
        id: `congress-${bill.congress}-${type}-${bill.number}`,
        source: "congress",
        jurisdiction: "United States",
        identifier: `${String(bill.type || "").toUpperCase()} ${bill.number}`,
        title: bill.title || "Official bill record",
        summary: latestAction.text || "",
        status: latestAction.text || "Recent update",
        bucket: classifyText(latestAction.text || ""),
        date: actionDate,
        dateLabel: "Latest action",
        type: "Federal bill",
        body: bill.originChamber || "",
        sponsor: "",
        officialUrl: `https://www.congress.gov/bill/${bill.congress}th-congress/${congressTypeSlug(type)}/${bill.number}`,
        sourceName: "Congress.gov",
        sourceUrl: "https://www.congress.gov/",
        evidence: "Official Congress.gov feed",
        lastModified: normalizeDate(bill.updateDate),
      };
    })
    .filter(Boolean);

  return {
    source: "congress",
    sourceName: "Congress.gov",
    sourceUrl: "https://www.congress.gov/",
    fetchedAt: new Date().toISOString(),
    items,
  };
}

export default async (request) => {
  if (request.method !== "GET") {
    return json({ error: "Use GET for this endpoint." }, 405);
  }

  const url = new URL(request.url);
  const source = url.searchParams.get("source") || "wa";
  const days = clampDays(url.searchParams.get("days"));

  try {
    if (source === "wa") return json(await getWashington(days));
    if (source === "seattle" || source === "king") {
      return json(await getLegistar(source, days));
    }
    if (source === "congress") return json(await getCongress(days));
    return json({ error: "Unknown source." }, 400);
  } catch (error) {
    console.error(`CivicTracker ${source} feed failed`, error);
    return json(
      {
        source,
        error: "The official source could not be reached.",
        detail: error instanceof Error ? error.message : "Unknown source error.",
        fetchedAt: new Date().toISOString(),
        items: [],
      },
      502,
    );
  }
};

export const config = {
  path: "/api/civic-data",
};
