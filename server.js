
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const { MongoClient, ObjectId } = require("mongodb");

const app = express();
const PORT = process.env.PORT || 5000;

const AUTH_BASE_URL = (
  process.env.BETTER_AUTH_URL || "http://localhost:3000"
).trim().replace(/\/+$/, "");

const JWKS_URL = `${AUTH_BASE_URL}/api/auth/jwks`;

const allowedOrigins = (
  process.env.CLIENT_URL || "http://localhost:3000"
)
  .split(",")
  .map((origin) => origin.trim());

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
  })
);

app.use(express.json({ limit: "1mb" }));

const client = new MongoClient(process.env.MONGODB_URI);

let booksCollection;
let borrowsCollection;

let joseModule;
let JWKS;

function isValidId(id) {
  return typeof id === "string" && ObjectId.isValid(id);
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function validText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function errorResponse(res, status, message) {
  return res.status(status).json({
    success: false,
    message,
  });
}

// JWT VERIFICATION

async function verifyJWT(req, res, next) {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return errorResponse(
        res,
        401,
        "JWT token is required. Please login."
      );
    }

    const token = authHeader.substring(7).trim();

    if (!token) {
      return errorResponse(res, 401, "JWT token is missing.");
    }

    if (!joseModule) {
      joseModule = await import("jose");

      JWKS = joseModule.createRemoteJWKSet(
        new URL(JWKS_URL)
      );
    }

    const { payload } = await joseModule.jwtVerify(
      token,
      JWKS,
      {
        issuer: AUTH_BASE_URL,
        audience: AUTH_BASE_URL,
        algorithms: ["EdDSA"],
      }
    );

    const email =
      typeof payload.email === "string"
        ? payload.email
        : null;

    if (!email) {
      return errorResponse(
        res,
        401,
        "JWT does not contain a valid user email."
      );
    }

    req.user = {
      id: payload.sub || payload.id,
      email,
      name: payload.name || "",
    };

    next();

  } catch (error) {
    console.error("JWT verification failed:", error.message);

    return errorResponse(
      res,
      401,
      "Invalid or expired JWT token. Please login again."
    );
  }
}

// DATABASE CONNECTION

async function connectDB() {
  if (!process.env.MONGODB_URI) {
    throw new Error("MONGODB_URI is missing from .env");
  }

  await client.connect();

  const db = client.db(
    process.env.DB_NAME || "booknook"
  );

  booksCollection = db.collection("books");
  borrowsCollection = db.collection("borrows");

  await booksCollection.createIndex({
    createdAt: -1,
  });

  await borrowsCollection.createIndex({
    userEmail: 1,
    borrowDate: -1,
  });

  await borrowsCollection.createIndex({
    bookId: 1,
    status: 1,
  });

  try {
    await borrowsCollection.createIndex(
      {
        bookId: 1,
        userEmail: 1,
      },
      {
        unique: true,
        partialFilterExpression: {
          status: "borrowed",
        },
        name: "unique_active_borrow_per_user_book",
      }
    );
  } catch (error) {
    console.warn(
      "Unique borrow index warning:",
      error.message
    );
  }

  console.log("MongoDB Connected Successfully");
  console.log("JWT verification configured:", JWKS_URL);
}

// HOME

app.get("/", (req, res) => {
  res.send("Welcome to BookNook API");
});

// HEALTH CHECK

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    message: "BookNook Server is Running",
  });
});

// GET ALL BOOKS

app.get("/api/books", async (req, res) => {
  try {
    const { search, category } = req.query;

    const filter = {};

    if (search && typeof search === "string") {
      const safeSearch = escapeRegex(search.trim());

      filter.$or = [
        {
          title: {
            $regex: safeSearch,
            $options: "i",
          },
        },
        {
          author: {
            $regex: safeSearch,
            $options: "i",
          },
        },
      ];
    }

    if (category && typeof category === "string") {
      filter.category = category;
    }

    const books = await booksCollection
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();

    res.json({
      success: true,
      count: books.length,
      books,
    });

  } catch (error) {
    console.error("Fetch books error:", error);
    errorResponse(res, 500, "Failed to fetch books.");
  }
});

// GET LATEST SIX BOOKS

app.get("/api/books/latest", async (req, res) => {
  try {
    const books = await booksCollection
      .find()
      .sort({ createdAt: -1 })
      .limit(6)
      .toArray();

    res.json({
      success: true,
      books,
    });

  } catch (error) {
    console.error("Latest books error:", error);
    errorResponse(res, 500, "Failed to fetch latest books.");
  }
});

// GET SINGLE BOOK

app.get("/api/books/:id", async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return errorResponse(res, 400, "Invalid book ID.");
    }

    const book = await booksCollection.findOne({
      _id: new ObjectId(req.params.id),
    });

    if (!book) {
      return errorResponse(res, 404, "Book not found.");
    }

    res.json({
      success: true,
      book,
    });

  } catch (error) {
    console.error("Single book error:", error);
    errorResponse(res, 500, "Failed to fetch book.");
  }
});

// GET MY BOOKS

app.get("/api/my-books", verifyJWT, async (req, res) => {
  try {
    const books = await booksCollection
      .find({
        addedBy: req.user.email,
      })
      .sort({ createdAt: -1 })
      .toArray();

    res.json({
      success: true,
      count: books.length,
      books,
    });

  } catch (error) {
    console.error("My books error:", error);
    errorResponse(res, 500, "Failed to fetch your books.");
  }
});

// ADD BOOK

app.post("/api/books", verifyJWT, async (req, res) => {
  try {
    const {
      title,
      author,
      image,
      category,
      description,
      quantity,
    } = req.body;

    if (
      !validText(title) ||
      !validText(author) ||
      !validText(image) ||
      !validText(category) ||
      !validText(description) ||
      quantity === undefined
    ) {
      return errorResponse(
        res,
        400,
        "All book fields are required."
      );
    }

    const parsedQuantity = Number(quantity);

    if (
      !Number.isInteger(parsedQuantity) ||
      parsedQuantity < 0
    ) {
      return errorResponse(
        res,
        400,
        "Quantity must be a non-negative integer."
      );
    }

    const newBook = {
      title: title.trim(),
      author: author.trim(),
      image: image.trim(),
      category: category.trim(),
      description: description.trim(),
      quantity: parsedQuantity,
      available: parsedQuantity,
      addedBy: req.user.email,
      createdAt: new Date(),
    };

    const result = await booksCollection.insertOne(newBook);

    res.status(201).json({
      success: true,
      message: "Book added successfully.",
      book: {
        ...newBook,
        _id: result.insertedId,
      },
    });

  } catch (error) {
    console.error("Add book error:", error);
    errorResponse(res, 500, "Failed to add book.");
  }
});

// UPDATE OWN BOOK

async function updateOwnBook(req, res) {
  try {
    if (!isValidId(req.params.id)) {
      return errorResponse(res, 400, "Invalid book ID.");
    }

    const bookId = new ObjectId(req.params.id);

    const currentBook = await booksCollection.findOne({
      _id: bookId,
      addedBy: req.user.email,
    });

    if (!currentBook) {
      return errorResponse(
        res,
        404,
        "Book not found or you do not own this book."
      );
    }

    const allowedFields = [
      "title",
      "author",
      "image",
      "category",
      "description",
    ];

    const updates = {};

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        if (!validText(req.body[field])) {
          return errorResponse(
            res,
            400,
            `${field} cannot be empty.`
          );
        }

        updates[field] = req.body[field].trim();
      }
    }

    if (req.body.quantity !== undefined) {
      const quantity = Number(req.body.quantity);

      if (!Number.isInteger(quantity) || quantity < 0) {
        return errorResponse(res, 400, "Invalid quantity.");
      }

      const borrowed =
        currentBook.quantity - currentBook.available;

      if (quantity < borrowed) {
        return errorResponse(
          res,
          400,
          "Quantity cannot be less than borrowed copies."
        );
      }

      updates.quantity = quantity;
      updates.available = quantity - borrowed;
    }

    if (Object.keys(updates).length === 0) {
      return errorResponse(
        res,
        400,
        "No valid update information provided."
      );
    }

    await booksCollection.updateOne(
      {
        _id: bookId,
        addedBy: req.user.email,
      },
      {
        $set: updates,
      }
    );

    res.json({
      success: true,
      message: "Book updated successfully.",
    });

  } catch (error) {
    console.error("Update book error:", error);
    errorResponse(res, 500, "Failed to update book.");
  }
}

app.put("/api/books/:id", verifyJWT, updateOwnBook);
app.patch("/api/books/:id", verifyJWT, updateOwnBook);

// DELETE OWN BOOK

app.delete("/api/books/:id", verifyJWT, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return errorResponse(res, 400, "Invalid book ID.");
    }

    const bookId = new ObjectId(req.params.id);

    const book = await booksCollection.findOne({
      _id: bookId,
      addedBy: req.user.email,
    });

    if (!book) {
      return errorResponse(
        res,
        404,
        "Book not found or you do not own this book."
      );
    }

    const activeBorrow = await borrowsCollection.findOne({
      bookId,
      status: "borrowed",
    });

    if (activeBorrow) {
      return errorResponse(
        res,
        400,
        "Cannot delete a book with active borrows."
      );
    }

    const result = await booksCollection.deleteOne({
      _id: bookId,
      addedBy: req.user.email,
    });

    if (!result.deletedCount) {
      return errorResponse(res, 404, "Book not found.");
    }

    res.json({
      success: true,
      message: "Book deleted successfully.",
    });

  } catch (error) {
    console.error("Delete book error:", error);
    errorResponse(res, 500, "Failed to delete book.");
  }
});

// BORROW BOOK

app.post("/api/borrows", verifyJWT, async (req, res) => {
  const dbSession = client.startSession();

  try {
    const { bookId, returnDate } = req.body;

    if (!isValidId(bookId) || !returnDate) {
      return errorResponse(
        res,
        400,
        "Valid book ID and return date are required."
      );
    }

    if (
      typeof returnDate !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(returnDate)
    ) {
      return errorResponse(
        res,
        400,
        "Please provide a valid return date."
      );
    }

    const parsedReturnDate = new Date(returnDate);

    if (
      Number.isNaN(parsedReturnDate.getTime()) ||
      parsedReturnDate.toISOString().slice(0, 10) !== returnDate ||
      parsedReturnDate <= new Date()
    ) {
      return errorResponse(
        res,
        400,
        "Return date must be a valid future date."
      );
    }

    const objectBookId = new ObjectId(bookId);

    await dbSession.withTransaction(async () => {
      const existingBorrow = await borrowsCollection.findOne(
        {
          bookId: objectBookId,
          userEmail: req.user.email,
          status: "borrowed",
        },
        { session: dbSession }
      );

      if (existingBorrow) {
        throw new Error(
          "You have already borrowed this book. Return it before borrowing again."
        );
      }

      const book = await booksCollection.findOne(
        { _id: objectBookId },
        { session: dbSession }
      );

      if (!book) {
        throw new Error("Book not found.");
      }

      if (book.available <= 0) {
        throw new Error("Book is not available.");
      }

      const updated = await booksCollection.updateOne(
        {
          _id: objectBookId,
          available: { $gt: 0 },
        },
        {
          $inc: { available: -1 },
        },
        { session: dbSession }
      );

      if (!updated.modifiedCount) {
        throw new Error("Book is no longer available.");
      }

      const borrow = {
        bookId: objectBookId,
        bookTitle: book.title,
        bookImage: book.image,
        userEmail: req.user.email,
        userName: req.user.name,
        borrowDate: new Date(),
        returnDate: parsedReturnDate,
        status: "borrowed",
      };

      await borrowsCollection.insertOne(borrow, {
        session: dbSession,
      });
    });

    res.status(201).json({
      success: true,
      message: "Book borrowed successfully.",
    });

  } catch (error) {
    console.error("Borrow error:", error);

    if (error.code === 11000) {
      return errorResponse(
        res,
        409,
        "You have already borrowed this book."
      );
    }

    errorResponse(res, 400, error.message);

  } finally {
    await dbSession.endSession();
  }
});

// GET MY BORROWS

app.get("/api/borrows", verifyJWT, async (req, res) => {
  try {
    const borrows = await borrowsCollection
      .find({
        userEmail: req.user.email,
      })
      .sort({ borrowDate: -1 })
      .toArray();

    res.json({
      success: true,
      count: borrows.length,
      borrows,
    });

  } catch (error) {
    console.error("Fetch borrows error:", error);

    errorResponse(
      res,
      500,
      "Failed to fetch borrow records."
    );
  }
});

// RETURN BOOK

app.delete("/api/borrows/:id", verifyJWT, async (req, res) => {
  const dbSession = client.startSession();

  try {
    if (!isValidId(req.params.id)) {
      return errorResponse(res, 400, "Invalid borrow ID.");
    }

    await dbSession.withTransaction(async () => {
      const borrow = await borrowsCollection.findOne(
        {
          _id: new ObjectId(req.params.id),
          userEmail: req.user.email,
          status: "borrowed",
        },
        { session: dbSession }
      );

      if (!borrow) {
        throw new Error(
          "Borrow record not found, already returned, or not owned by you."
        );
      }

      const updated = await borrowsCollection.updateOne(
        {
          _id: borrow._id,
          userEmail: req.user.email,
          status: "borrowed",
        },
        {
          $set: {
            status: "returned",
            actualReturnDate: new Date(),
          },
        },
        { session: dbSession }
      );

      if (!updated.modifiedCount) {
        throw new Error("Book return failed.");
      }

      const restored = await booksCollection.updateOne(
        {
          _id: borrow.bookId,
        },
        {
          $inc: {
            available: 1,
          },
        },
        { session: dbSession }
      );

      if (!restored.matchedCount) {
        throw new Error("Original book record not found.");
      }
    });

    res.json({
      success: true,
      message: "Book returned successfully.",
    });

  } catch (error) {
    console.error("Return book error:", error);
    errorResponse(res, 400, error.message);

  } finally {
    await dbSession.endSession();
  }
});

// 404 HANDLER

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "API route not found.",
  });
});

// GLOBAL ERROR HANDLER

app.use((error, req, res, next) => {
  console.error("Server error:", error);

  if (res.headersSent) {
    return next(error);
  }

  res.status(500).json({
    success: false,
    message: "Internal server error.",
  });
});

// START SERVER

connectDB()
  .then(() => {
    app.listen(PORT, () => {
      console.log(
        `BookNook Server running at http://localhost:${PORT}`
      );
    });
  })
  .catch((error) => {
    console.error("Server startup failed:", error);
    process.exit(1);
  });
