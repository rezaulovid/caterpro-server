import { MongoClient, type Db } from "mongodb";
import { env } from "../config/env.js";

let client: MongoClient | null = null;
let database: Db | null = null;

/** Connects to MongoDB once and reuses the connection for the process lifetime. */
export async function connectToDatabase(): Promise<Db> {
  if (database) return database;

  client = new MongoClient(env.mongodbUri, {
    serverSelectionTimeoutMS: 10_000,
  });

  await client.connect();
  database = client.db(env.mongodbDb);

  await database.command({ ping: 1 });
  console.info(
    `[db] Connected to MongoDB database "${env.mongodbDb}"`
  );

  return database;
}

/** Returns the connected database, throwing when startup did not connect. */
export function getDb(): Db {
  if (!database) {
    throw new Error(
      "MongoDB is not connected. Call connectToDatabase() during startup."
    );
  }

  return database;
}

export function getMongoClient(): MongoClient {
  if (!client) {
    throw new Error(
      "MongoDB is not connected. Call connectToDatabase() during startup."
    );
  }
  return client;
}

export async function closeDatabase(): Promise<void> {
  if (client) {
    await client.close();
    client = null;
    database = null;
  }
}
