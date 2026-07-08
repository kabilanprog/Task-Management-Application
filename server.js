require('dotenv').config();
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');
const path = require('path');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const url = require('url');
const db = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-key-12345-taskmanager-security-token';

// Middlewares
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Authentication Middleware
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  
  if (!token) {
    return res.status(401).json({ error: 'Access token missing' });
  }

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    if (err) {
      return res.status(403).json({ error: 'Invalid or expired token' });
    }
    req.user = decoded; // Contains userId and username
    next();
  });
}

// --- REST API ENDPOINTS ---

// Auth - Register
app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, password, fullName, avatarUrl } = req.body;

    if (!username || !password || !fullName) {
      return res.status(400).json({ error: 'Please fill in username, password, and full name' });
    }

    const existingUser = await db.getUserByUsername(username);
    if (existingUser) {
      return res.status(400).json({ error: 'Username is already taken' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await db.createUser({
      username,
      passwordHash,
      fullName,
      avatarUrl
    });

    const token = jwt.sign({ userId: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });

    res.status(201).json({
      message: 'Registration successful',
      token,
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        avatarUrl: user.avatarUrl
      }
    });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Auth - Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: 'Please provide username and password' });
    }

    const user = await db.getUserByUsername(username);
    if (!user) {
      return res.status(400).json({ error: 'Invalid username or password' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(400).json({ error: 'Invalid username or password' });
    }

    const token = jwt.sign({ userId: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });

    res.json({
      message: 'Login successful',
      token,
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        avatarUrl: user.avatarUrl
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Auth - Get Current User
app.get('/api/auth/me', authenticateToken, async (req, res) => {
  try {
    const user = await db.getUserById(req.user.userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    res.json({
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        avatarUrl: user.avatarUrl
      }
    });
  } catch (error) {
    console.error('Auth-me error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Tasks - Get List (with filters & search)
app.get('/api/tasks', authenticateToken, async (req, res) => {
  try {
    let tasks = await db.getTasks(req.user.userId);
    const { status, priority, category, search, sortBy } = req.query;

    // Apply filtering
    if (status) {
      tasks = tasks.filter(t => t.status === status);
    }
    if (priority) {
      tasks = tasks.filter(t => t.priority === priority);
    }
    if (category) {
      tasks = tasks.filter(t => t.category.toLowerCase() === category.toLowerCase());
    }
    if (search) {
      const q = search.toLowerCase();
      tasks = tasks.filter(t => 
        t.title.toLowerCase().includes(q) || 
        t.description.toLowerCase().includes(q)
      );
    }

    // Apply sorting
    if (sortBy === 'dueDate') {
      tasks.sort((a, b) => {
        if (!a.dueDate) return 1;
        if (!b.dueDate) return -1;
        return new Date(a.dueDate) - new Date(b.dueDate);
      });
    } else if (sortBy === 'priority') {
      const priorityOrder = { high: 3, medium: 2, low: 1 };
      tasks.sort((a, b) => (priorityOrder[b.priority] || 0) - (priorityOrder[a.priority] || 0));
    } else {
      // Default: Newest first
      tasks.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    }

    res.json(tasks);
  } catch (error) {
    console.error('Get tasks error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Tasks - Create
app.post('/api/tasks', authenticateToken, async (req, res) => {
  try {
    const { title, description, status, priority, category, dueDate } = req.body;
    
    const newTask = await db.createTask({
      userId: req.user.userId,
      title,
      description,
      status,
      priority,
      category,
      dueDate
    });

    // Notify user's active WebSocket clients of creation
    broadcastToUser(req.user.userId, {
      event: 'task_created',
      task: newTask
    });

    res.status(201).json(newTask);
  } catch (error) {
    console.error('Create task error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Tasks - Update
app.put('/api/tasks/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const task = await db.getTaskById(id);
    
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    if (task.userId !== req.user.userId) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const updatedTask = await db.updateTask(id, req.user.userId, req.body);
    if (!updatedTask) {
      return res.status(404).json({ error: 'Failed to update task' });
    }

    // Notify user's active WebSocket clients of update
    broadcastToUser(req.user.userId, {
      event: 'task_updated',
      task: updatedTask
    });

    res.json(updatedTask);
  } catch (error) {
    console.error('Update task error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Tasks - Delete
app.delete('/api/tasks/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const task = await db.getTaskById(id);
    
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    if (task.userId !== req.user.userId) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const deleted = await db.deleteTask(id, req.user.userId);
    if (!deleted) {
      return res.status(400).json({ error: 'Failed to delete task' });
    }

    // Notify user's active WebSocket clients of deletion
    broadcastToUser(req.user.userId, {
      event: 'task_deleted',
      taskId: id
    });

    res.json({ message: 'Task deleted successfully', id });
  } catch (error) {
    console.error('Delete task error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Catch-all route for Single Page Application routing (sends index.html)
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// --- HTTP SERVER & WEBSOCKET SETUP ---
const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true });

// Attach WS upgrade logic
server.on('upgrade', (request, socket, head) => {
  const parsedUrl = url.parse(request.url, true);
  const token = parsedUrl.query.token;

  if (!token) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    if (err) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.userId = decoded.userId;
      ws.username = decoded.username;
      wss.emit('connection', ws, request);
    });
  });
});

// Handle WebSocket connections
wss.on('connection', (ws) => {
  console.log(`WebSocket client connected for user: ${ws.username} (${ws.userId})`);

  ws.on('close', () => {
    console.log(`WebSocket client disconnected for user: ${ws.username}`);
  });
  
  ws.on('error', (err) => {
    console.error(`WebSocket error for user ${ws.username}:`, err);
  });
});

// Real-time broadcast helper to a specific user
function broadcastToUser(userId, payload) {
  let count = 0;
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN && client.userId === userId) {
      client.send(JSON.stringify(payload));
      count++;
    }
  });
  // console.log(`Broadcasted event ${payload.event} to ${count} clients of user ${userId}`);
}

// Start Server
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
