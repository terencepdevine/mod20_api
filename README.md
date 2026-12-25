# Mod20 API

Express.js backend API server for the Mod20 gaming system management platform.

## Overview

A robust Node.js API server built with Express and TypeScript, providing RESTful endpoints for managing tabletop gaming systems, character races, roles, traits, and media assets. Features comprehensive CRUD operations, image processing, and MongoDB integration with Mongoose ODM.

## Tech Stack

- **Runtime**: Node.js with TypeScript compilation
- **Framework**: Express.js for HTTP server and routing
- **Database**: MongoDB with Mongoose ODM
- **Image Processing**: Sharp for image optimization and resizing
- **File Upload**: Multer for multipart form handling
- **Type Safety**: Shared types from @mod20/types package
- **Build**: TypeScript compiler with watch mode for development

## Project Structure

### Core Directories

```
├── controllers/         # Request handlers and business logic
├── models/             # Mongoose schemas and data models
├── routes/             # Express route definitions
├── utils/              # Utility functions and helpers
├── public/             # Static file serving (images, media)
│   └── img/media/      # Processed image storage
├── app.ts              # Express application setup
├── app.js              # Compiled JavaScript entry point
└── package.json        # Dependencies and scripts
```

## Key Features

### RESTful API Design
- **Resource-Based**: Clear URL patterns following REST conventions
- **HTTP Methods**: Proper use of GET, POST, PUT, DELETE
- **Status Codes**: Appropriate HTTP status code responses
- **Error Handling**: Comprehensive error handling with custom error classes

### Database Integration
- **MongoDB**: Document-based storage for flexible gaming content
- **Mongoose ODM**: Schema validation and relationship management
- **Population**: Automatic relationship resolution for related entities
- **Indexing**: Optimized queries with proper database indexing

### Image Processing Pipeline
- **Sharp Integration**: High-performance image processing
- **Multiple Variants**: Automatic generation of background and gallery sizes
- **File Management**: Organized storage with timestamp-based naming
- **Metadata Tracking**: Complete image metadata and processing information

### Comprehensive CRUD Operations
- **Systems**: Create, read, update, delete game systems
- **Races**: Manage character races with speed attributes and traits
- **Roles**: Handle character classes with abilities and proficiencies
- **Traits**: Create reusable character features with ordering
- **Media**: Upload, process, and serve image assets

## Response Shape

Every response has the same shape, typed in `@mod20/types` (`ApiItemResponse<T>`, `ApiListResponse<T>`, `ApiErrorResponse`). Records always carry `id`, never `_id` or `__v`, at every depth, populated or not. Requests use `id` too: a body with `_id` anywhere is a 400 that names where it is.

**One record**: `{ status: 'success', data: record }`

```http
GET /api/v1/systems/my-system/traits/darkvision
```
```json
{
  "status": "success",
  "data": { "id": "665f1c2e9b1e8a0012a4b7c1", "name": "Darkvision", "slug": "darkvision", "description": "<p>You can see in dim light within 60 feet.</p>", "system": "665f1c2e9b1e8a0012a4b6f0", "order": 0 }
}
```

**A list**: `{ status: 'success', results, data: record[] }`, where `results` is the number of records

```http
GET /api/v1/systems/my-system/traits
```
```json
{
  "status": "success",
  "results": 2,
  "data": [
    { "id": "665f1c2e9b1e8a0012a4b7c1", "name": "Darkvision", "slug": "darkvision" },
    { "id": "665f1c2e9b1e8a0012a4b7c9", "name": "Fey Ancestry", "slug": "fey-ancestry" }
  ]
}
```

**Lists are summaries.** Powers, equipment, feats, backgrounds, races, roles, subroles and systems are listed as summaries (`PowerListSummary`, `EquipmentListSummary`, ...): only what a card, table row or picker shows. The single-record route returns everything. Words the rows share are sent once in `included`: a list of powers carries each power system's labels, rules and categories, and the time units and area shapes its rows use, and the rows point at them by id.

**Every list takes** `?search=` (names containing it, any case; special characters match themselves), `?sort=` (the list's sort fields, comma-separated, `-` for descending: `?sort=-tier,name`), `?limit=` (1 to 200) and `?page=` (from 1, with a limit), beside its own filters (`?type=`, `?tier=`, `?category=`, ...). Without a limit every record comes back, as pickers need. With one, `total`, `page` and `pages` sit beside `results`:

```http
GET /api/v1/systems/my-system/equipment?type=gear&search=rope&limit=20&page=1
```
```json
{ "status": "success", "results": 3, "total": 3, "page": 1, "pages": 1, "data": [ ... ] }
```

**Several system lists at once**: `GET /systems/:systemSlug/lists?kinds=sizes,conditions` returns `{ sizes: [...], conditions: [...] }` (every kind without `kinds`; an unknown kind is a 400), for forms that need several lists.

**A delete**: `204 No Content`, with no body

```http
DELETE /api/v1/systems/my-system/traits/darkvision
```

**An error**: `{ status, message, errors? }`, where `status` is `'fail'` for 4xx and `'error'` for 5xx (outside production, `error` and `stack` add debugging details). A refused request lists each problem at its field's path in the request in `errors`, every problem at once where the parser can, so a form can show them beside its inputs; `message` says them all.

```json
{
  "status": "fail",
  "message": "A role must have a name. Role: Spellcasting: startLevel must be a whole number from 1 to 20",
  "errors": [
    { "field": "name", "message": "A role must have a name" },
    { "field": "casting.0.startLevel", "message": "Role: Spellcasting: startLevel must be a whole number from 1 to 20" }
  ]
}
```

Database validation errors come back the same way, in plain words ("Name must have at least 4 characters"). A body that isn't valid JSON or an id that isn't one is a 400; a body or file over its limit is a 413 that names the limit.

**New nested items others point at**: a new item that another part of the same request points at carries a temporary key instead of an id, and the request points at the key. The API gives the item its id before checking anything; keys are never stored, and a key that matches nothing is a 400. Two places use them: a role's new class table columns (`{ key: "new-1", name, ... }`), counted by casting amounts (`{ type: "column", column: "new-1" }`), and a system's new languages, granted by starting languages in the same update.

Logging in, signing up and changing a password also send the login token beside the user: `{ status: 'success', token, data: user }`.

The controllers send responses through `utils/respond.ts` (`sendItem`, `sendList`, `sendDeleted`). `tests/responseShape.test.ts` calls every GET route and checks the shape.

## Build and Development

### Development Commands
```bash
npm run dev          # Start development server with ts-node
npm run build        # Compile TypeScript to JavaScript
npm run watch        # TypeScript watch mode compilation
npm start           # Run compiled JavaScript server
npm test            # Build, then run the tests (in-memory MongoDB, no config.env)
npm run test:watch  # Re-run tests on change
npm run typecheck   # Type check the app and the tests
```

### Critical Build Requirements
⚠️ **MANDATORY**: Run `npm run build` after ANY changes to `.ts` files

The server runs compiled JavaScript (.js files), not TypeScript directly. Without building:
- TypeScript changes will NOT take effect
- New schema fields won't appear in API responses
- Server restart alone is insufficient

## Related Repositories

- **mod20_client**: React frontend that consumes this API
- **mod20_types**: Shared TypeScript type definitions

## Contributing

### Development Workflow
1. Make changes to TypeScript files (`.ts`)
2. Run `npm run build` to compile changes
3. Restart the server to load new JavaScript
4. Test API endpoints with updated functionality
5. Ensure all relationships and populate queries work correctly
