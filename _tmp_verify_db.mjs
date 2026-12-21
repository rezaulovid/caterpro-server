// Temporary verification fixture helper — deleted after live checks.
import "dotenv/config"
import { MongoClient } from "mongodb"

const client = new MongoClient(process.env.MONGODB_URI)
await client.connect()
const db = client.db("caterpro")

const [, , command, email, roleArg] = process.argv

if (command === "promote-manager") {
  const user = await db.collection("user").findOne({ email })
  if (!user) throw new Error("user not found")
  await db.collection("user").updateOne(
    { _id: user._id },
    {
      $set: {
        role: roleArg || "catering_manager",
        emailVerified: true,
        isActive: true,
        managerApprovalStatus: "approved",
        managerApprovedAt: new Date(),
        updatedAt: new Date(),
      },
    }
  )
  const userId = user._id.toString()
  const now = new Date()
  await db.collection("managerProfiles").updateOne(
    { userId },
    {
      $setOnInsert: {
        _id: user._id,
        userId,
        businessName: "Verification Catering Co.",
        description: "Temporary catering business created for dashboard verification.",
        contactNumber: "+8801712345678",
        address: "House 12, Road 5, Dhanmondi, Dhaka",
        image: null,
        createdAt: now,
        updatedAt: now,
      },
    },
    { upsert: true }
  )
  console.log(JSON.stringify({ promoted: userId, email, role: roleArg || "catering_manager" }))
} else if (command === "set-role") {
  const user = await db.collection("user").findOne({ email })
  if (!user) throw new Error("user not found")
  await db.collection("user").updateOne(
    { _id: user._id },
    { $set: { role: roleArg, updatedAt: new Date() } }
  )
  console.log(JSON.stringify({ id: user._id.toString(), email, role: roleArg }))
} else if (command === "cleanup") {
  const users = await db.collection("user").find({ email: { $in: [email, roleArg] } }).toArray()
  const ids = users.flatMap((u) => [u._id.toString(), u._id])
  const userIds = users.map((u) => u._id.toString())
  const emails = users.map((u) => u.email)
  const counts = {}
  counts.user = (await db.collection("user").deleteMany({ _id: { $in: users.map((u) => u._id) } })).deletedCount
  for (const name of ["session", "account"]) {
    counts[name] = (await db.collection(name).deleteMany({ userId: { $in: ids } })).deletedCount
  }
  counts.managerProfiles = (await db.collection("managerProfiles").deleteMany({ userId: { $in: ids } })).deletedCount
  const or = [
    { managerId: { $in: ids } },
    { customerId: { $in: ids } },
    { userId: { $in: ids } },
    { actorId: { $in: ids } },
    { targetId: { $in: ids } },
    { customerEmail: { $in: emails } },
  ]
  const bookings = await db.collection("bookings").find({ $or: or }).project({ _id: 1 }).toArray()
  const packages = await db.collection("packages").find({ $or: or }).project({ _id: 1 }).toArray()
  const bookingIds = bookings.flatMap((b) => [b._id, b._id.toString()])
  for (const name of ["bookings", "packages", "transactions", "reviews", "notifications", "auditLogs"]) {
    const filter = name === "transactions"
      ? { $or: [...or, { bookingId: { $in: bookingIds } }] }
      : { $or: or }
    counts[name] = (await db.collection(name).deleteMany(filter)).deletedCount
  }
  console.log(JSON.stringify({ users: emails, counts }, null, 2))
} else if (command === "counts") {
  const result = {}
  for (const name of ["user", "categories", "packages", "bookings", "transactions", "notifications", "managerProfiles", "session", "auditLogs"]) {
    result[name] = await db.collection(name).countDocuments()
  }
  console.log(JSON.stringify(result))
} else {
  console.log("unknown command")
}

await client.close()
