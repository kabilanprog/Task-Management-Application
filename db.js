const fs = require('fs').promises;
const path = require('path');

const DB_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DB_DIR, 'db.json');
const TEMP_FILE = path.join(DB_DIR, 'db.json.tmp');

const DEFAULT_SCHEMA = {
  users: [],
  tasks: []
};

// Ensure data directory and db file exist
async function initDb() {
  try {
    await fs.mkdir(DB_DIR, { recursive: true });
    try {
      await fs.access(DB_FILE);
    } catch {
      // File doesn't exist, create it with default schema
      await fs.writeFile(DB_FILE, JSON.stringify(DEFAULT_SCHEMA, null, 2), 'utf8');
    }
  } catch (error) {
    console.error('Failed to initialize database folder:', error);
    throw error;
  }
}

// Read database contents
async function readDb() {
  try {
    await initDb();
    const data = await fs.readFile(DB_FILE, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    console.error('Error reading database file, returning default schema:', error);
    return JSON.parse(JSON.stringify(DEFAULT_SCHEMA));
  }
}

// Write database contents atomically to prevent file corruption
async function writeDb(data) {
  try {
    await initDb();
    const jsonStr = JSON.stringify(data, null, 2);
    // Write to a temporary file first
    await fs.writeFile(TEMP_FILE, jsonStr, 'utf8');
    // Rename temporary file to database file (atomic operation in OS)
    await fs.rename(TEMP_FILE, DB_FILE);
  } catch (error) {
    console.error('Error writing to database atomically:', error);
    throw error;
  }
}

// Helper to generate UUID-like unique strings
function generateId() {
  return Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
}

// Database API helper methods
const db = {
  // --- USER API ---
  async getUsers() {
    const data = await readDb();
    return data.users;
  },

  async getUserByUsername(username) {
    const users = await this.getUsers();
    return users.find(u => u.username.toLowerCase() === username.toLowerCase());
  },

  async getUserById(id) {
    const users = await this.getUsers();
    return users.find(u => u.id === id);
  },

  async createUser({ username, passwordHash, fullName, avatarUrl }) {
    const data = await readDb();
    const newUser = {
      id: generateId(),
      username,
      passwordHash,
      fullName,
      avatarUrl: avatarUrl || `https://api.dicebear.com/7.x/adventurer/svg?seed=${encodeURIComponent(username)}`,
      createdAt: new Date().toISOString()
    };
    data.users.push(newUser);
    await writeDb(data);
    return newUser;
  },

  // --- TASK API ---
  async getTasks(userId) {
    const data = await readDb();
    return data.tasks.filter(t => t.userId === userId);
  },

  async getTaskById(id) {
    const data = await readDb();
    return data.tasks.find(t => t.id === id);
  },

  async createTask({ userId, title, description, status, priority, category, dueDate }) {
    const data = await readDb();
    const newTask = {
      id: generateId(),
      userId,
      title: title || 'Untitled Task',
      description: description || '',
      status: status || 'todo', // todo, in-progress, done
      priority: priority || 'medium', // low, medium, high
      category: category || 'General',
      dueDate: dueDate || null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    data.tasks.push(newTask);
    await writeDb(data);
    return newTask;
  },

  async updateTask(id, userId, updates) {
    const data = await readDb();
    const taskIdx = data.tasks.findIndex(t => t.id === id && t.userId === userId);
    if (taskIdx === -1) return null;

    const allowedUpdates = ['title', 'description', 'status', 'priority', 'category', 'dueDate'];
    const task = data.tasks[taskIdx];

    allowedUpdates.forEach(field => {
      if (updates[field] !== undefined) {
        task[field] = updates[field];
      }
    });

    task.updatedAt = new Date().toISOString();
    data.tasks[taskIdx] = task;
    await writeDb(data);
    return task;
  },

  async deleteTask(id, userId) {
    const data = await readDb();
    const taskIdx = data.tasks.findIndex(t => t.id === id && t.userId === userId);
    if (taskIdx === -1) return false;

    data.tasks.splice(taskIdx, 1);
    await writeDb(data);
    return true;
  }
};

module.exports = db;
