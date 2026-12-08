import { DomainError } from '../domain/errors.js';

export class Router {
  #routes = [];

  add(method, path, handler) {
    if (typeof method !== 'string' || !method.trim() || typeof path !== 'string' || !path.startsWith('/')) {
      throw new TypeError('A route requires an HTTP method and an absolute path');
    }
    if (typeof handler !== 'function') throw new TypeError('A route handler must be a function');

    const segments = path.split('/').slice(1);
    this.#routes.push({ method: method.toUpperCase(), path, segments, handler });
    return this;
  }

  get(path, handler) {
    return this.add('GET', path, handler);
  }

  post(path, handler) {
    return this.add('POST', path, handler);
  }

  delete(path, handler) {
    return this.add('DELETE', path, handler);
  }

  #matchSegments(routeSegments, requestedSegments) {
    if (routeSegments.length !== requestedSegments.length) return null;

    const params = {};
    for (let index = 0; index < routeSegments.length; index += 1) {
      const expected = routeSegments[index];
      const actual = requestedSegments[index];
      if (expected.startsWith(':')) {
        if (!actual) return null;
        try {
          params[expected.slice(1)] = decodeURIComponent(actual);
        } catch {
          throw new DomainError('INVALID_PATH', 'The request path is invalid');
        }
      } else if (expected !== actual) {
        return null;
      }
    }
    return params;
  }

  match(method, path) {
    const requestedSegments = path.split('/').slice(1);

    for (const route of this.#routes) {
      if (route.method !== method.toUpperCase()) continue;
      const params = this.#matchSegments(route.segments, requestedSegments);
      if (params) return { handler: route.handler, params };
    }
    return null;
  }

  allowedMethods(path) {
    const requestedSegments = path.split('/').slice(1);
    const methods = [];

    for (const route of this.#routes) {
      if (this.#matchSegments(route.segments, requestedSegments) && !methods.includes(route.method)) {
        methods.push(route.method);
      }
    }
    return methods;
  }
}
