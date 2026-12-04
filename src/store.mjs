import { randomUUID } from "node:crypto";

/**
 * In-memory task store. Deliberately tiny: M03 is about the runtime and the
 * HTTP layer, and M05 onwards owns real persistence.
 */
export function createTaskStore(initialTasks = []) {
  const tasks = new Map(initialTasks.map((task) => [task.id, task]));

  return {
    list() {
      return [...tasks.values()];
    },
    size() {
      return tasks.size;
    },
    create({ title }) {
      const task = {
        id: randomUUID(),
        title,
        done: false,
        createdAt: new Date().toISOString(),
      };
      tasks.set(task.id, task);
      return task;
    },
  };
}

export function seedTasks(createdAt = new Date().toISOString()) {
  return [
    { id: randomUUID(), title: "Read the Node.js runtime chapter", done: true, createdAt },
    { id: randomUUID(), title: "Build the bare node:http server", done: false, createdAt },
  ];
}
