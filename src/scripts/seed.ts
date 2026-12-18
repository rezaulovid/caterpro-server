import { categories } from "../db/collections.js";
import { ensureIndexes } from "../db/indexes.js";
import { closeDatabase, connectToDatabase } from "../db/mongo.js";

/**
 * Seeds the required Catering Categories. Safe to run repeatedly.
 * Users (admin/managers/customers) are intentionally NOT seeded here because
 * credentials must be created through BetterAuth, not hardcoded.
 */
const seedCategories = [
  {
    name: "Wedding Catering",
    slug: "wedding",
    description:
      "Elegant multi-course catering and banquet service for weddings and receptions.",
    icon: "wedding",
  },
  {
    name: "Corporate Catering",
    slug: "corporate",
    description:
      "Polished catering for meetings, conferences, product launches and company events.",
    icon: "corporate",
  },
  {
    name: "Birthday Catering",
    slug: "birthday",
    description:
      "Fun, colourful party menus, cakes and sharing platters for birthdays of every age.",
    icon: "birthday",
  },
  {
    name: "Outdoor Catering",
    slug: "outdoor",
    description:
      "Open-air catering with grilled platters, seasonal sides and refreshing drinks.",
    icon: "outdoor",
  },
  {
    name: "Family Event Catering",
    slug: "family",
    description:
      "Warm, generous menus for family gatherings, reunions and intimate celebrations.",
    icon: "family",
  },
];

async function main(): Promise<void> {
  await connectToDatabase();
  await ensureIndexes();

  const now = new Date();

  for (const category of seedCategories) {
    await categories().updateOne(
      { slug: category.slug },
      {
        $setOnInsert: {
          ...category,
          image: null,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        },
      },
      { upsert: true }
    );
  }

  const total = await categories().countDocuments();
  console.info(
    `[seed] Categories seeded (${seedCategories.length} upserted, ${total} total).`
  );
}

main()
  .catch((error) => {
    console.error("[seed] Failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDatabase();
  });
