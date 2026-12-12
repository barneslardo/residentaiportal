#!/usr/bin/env node
/**
 * Refill the 311 queue with open tickets for a demo, without touching any
 * other data (unlike `scripts/db.sh seed`, which wipes everything).
 *
 *   node scripts/add-311-tickets.mjs --dry-run
 *   node scripts/add-311-tickets.mjs
 *
 * Safe to re-run: a ticket is skipped while an unfinished copy of it is still in
 * the queue, so running it after a demo only replaces the ones that were closed.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
for (const line of readFileSync(path.join(root, ".env"), "utf8").split("\n")) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
  const [key, ...rest] = trimmed.split("=");
  process.env[key.trim()] ??= rest.join("=").trim().replace(/^["']|["']$/g, "");
}

const { REQUEST_SLA_DAYS, formatReference } = await import(`${root}/packages/shared/dist/index.js`);
const { prisma } = await import(`${root}/apps/api/dist/lib/prisma.js`);
const dryRun = process.argv.includes("--dry-run");

const DANA = "dana.whitfield@riverbend.example";
const MARCUS = "marcus.oyelaran@riverbend.example";
const PRIYA = "priya.raghunathan@riverbend.example";
const ELEANOR = "eleanor.kaminski@riverbend.example";
const TOBIAS = "tobias.brandt@riverbend.example";

/** One per category. `hoursAgo` sets the opened date; the target date follows from the SLA. */
const TICKETS = [
  { hoursAgo: 12 * 24, by: ELEANOR, category: "sidewalk_damage", priority: "normal", address: "40 Founders Square", crossStreet: "Market Street",
    description: "Sidewalk panel has heaved about three inches outside the library entrance. A neighbor's wheelchair could not get past it." },
  { hoursAgo: 11 * 24, by: PRIYA, category: "illegal_dumping", priority: "normal", address: "Quarry Ridge Trailhead parking lot", crossStreet: "Quarry Ridge Drive",
    description: "Two mattresses, a couch and a pile of tires dumped at the back of the trailhead parking lot." },
  { hoursAgo: 6 * 24, by: TOBIAS, category: "graffiti", priority: "low", address: "North Levee Road underpass", crossStreet: "River Street",
    description: "Spray paint across the bottom of the river mural in the pedestrian underpass." },
  { hoursAgo: 4 * 24, by: TOBIAS, category: "snow_removal", priority: "high", address: "3300 block of North Levee Road", crossStreet: "Boat Launch Road",
    description: "The plow left a ridge of ice across the bus stop. Riders are standing in the traffic lane to board." },
  { hoursAgo: 3 * 24, by: MARCUS, category: "noise_complaint", priority: "low", address: "110 Millrace Court", crossStreet: null,
    description: "Contractor has been running a concrete saw before 6 AM three mornings in a row." },
  { hoursAgo: 52, by: MARCUS, category: "pothole", priority: "normal", address: "Millrace Court at Founders Square", crossStreet: "Founders Square",
    description: "Pothole about two feet wide in the right turn lane, deep enough that cars swerve around it." },
  { hoursAgo: 46, by: DANA, category: "other", priority: "normal", address: "Cedar Hollow Lane at Alder Street", crossStreet: "Alder Street",
    description: "Storm drain is packed with leaves and ice. Meltwater is pooling across the intersection and refreezing overnight." },
  { hoursAgo: 28, by: DANA, category: "streetlight_out", priority: "high", address: "Cedar Hollow Elementary crosswalk", crossStreet: "Birch Street",
    description: "The light over the school crosswalk is out. It is dark when kids walk to school in the morning." },
  { hoursAgo: 25, by: PRIYA, category: "missed_collection", priority: "normal", address: "1200 block of Quarry Ridge Drive", crossStreet: null,
    description: "Recycling was skipped for the whole block. Every cart is still full at the curb." },
  { hoursAgo: 20, by: ELEANOR, category: "downed_tree", priority: "normal", address: "Founders Square park, north path", crossStreet: "Market Street",
    description: "A large limb snapped under the ice and is hanging over the walking path by the gazebo." },
  { hoursAgo: 5, by: PRIYA, category: "stray_animal", priority: "high", address: "Quarry Ridge Park playground", crossStreet: "Quarry Ridge Drive",
    description: "Limping brown dog with no collar near the playground. Friendly, but will not let anyone close enough to help." },
  { hoursAgo: 2, by: MARCUS, category: "water_main_break", priority: "emergency", address: "76 Millrace Court", crossStreet: "River Street",
    description: "Water is bubbling up through the pavement and running down the gutter. Pressure in the building has dropped." },
];

function addBusinessDays(from, days) {
  const date = new Date(from);
  for (let left = days; left > 0; ) {
    date.setDate(date.getDate() + 1);
    if (date.getDay() !== 0 && date.getDay() !== 6) left -= 1;
  }
  return date;
}

try {
  await prisma.$transaction(async (tx) => {
    const residents = new Map((await tx.resident.findMany({ select: { id: true, email: true } })).map((r) => [r.email, r.id]));
    const unfinished = new Set(
      (await tx.serviceRequest.findMany({ where: { status: { notIn: ["closed", "duplicate"] } }, select: { description: true } })).map((r) => r.description)
    );
    // The portal numbers new requests from the row count, so continue from it.
    let seq = await tx.serviceRequest.count();
    let added = 0;

    for (const t of TICKETS) {
      if (unfinished.has(t.description)) {
        console.log(`skip   ${t.category} (already in the queue)`);
        continue;
      }
      const openedAt = new Date(Date.now() - t.hoursAgo * 3_600_000);
      const dueBy = addBusinessDays(openedAt, REQUEST_SLA_DAYS[t.category]);
      const requestNumber = formatReference("SR", ++seq);
      if (!dryRun) {
        await tx.serviceRequest.create({
          data: {
            requestNumber,
            residentId: residents.get(t.by) ?? null,
            reportedBy: t.by,
            category: t.category,
            description: t.description,
            address: t.address,
            crossStreet: t.crossStreet,
            priority: t.priority,
            status: "open",
            openedAt,
            dueBy,
            updates: { create: { note: "Reported through the resident portal.", author: t.by, statusTo: "open", createdAt: openedAt } },
          },
        });
      }
      added += 1;
      console.log(`${dryRun ? "would add" : "added"} ${requestNumber}  ${t.category.padEnd(17)} ${t.priority.padEnd(9)} due ${dueBy.toISOString().slice(0, 10)}${dueBy < new Date() ? "  (past SLA)" : ""}`);
    }
    console.log(`${added} ticket(s) ${dryRun ? "would be added" : "added"}.`);
  });
} finally {
  await prisma.$disconnect();
}
