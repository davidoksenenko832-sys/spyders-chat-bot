export const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "Orion Telegram Support Integration API",
    version: "1.0.0",
    description:
      "Authenticated server-to-server API for forwarding support requests to Telegram admins. It does not expose moderation actions or execute commands.",
  },
  paths: {
    "/api/v1/support-requests": {
      post: {
        operationId: "submitSupportRequest",
        summary: "Submit a support request",
        description:
          "Forwards a request to configured admin Telegram accounts. This is a one-way notification and does not provide a reply callback.",
        security: [{ BearerAuth: [] }],
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: false,
            description:
              "Optional retry key. The same key and payload return the original ticket ID for 10 minutes; reusing the key with a different payload returns 409.",
            schema: {
              type: "string",
              minLength: 1,
              maxLength: 128,
              pattern: "^[A-Za-z0-9._:-]+$",
            },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: false,
                required: ["text"],
                properties: {
                  text: {
                    type: "string",
                    minLength: 1,
                    maxLength: 2500,
                    pattern: "^(?=.*\\S)[^\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]+$",
                    description: "Request text sent to the configured Telegram admins.",
                  },
                  source: {
                    type: "string",
                    minLength: 1,
                    maxLength: 64,
                    pattern: "^(?=.*\\S)[^\\x00-\\x1F\\x7F]+$",
                  },
                  reference: {
                    type: "string",
                    minLength: 1,
                    maxLength: 100,
                    pattern: "^[A-Za-z0-9._:-]+$",
                  },
                },
              },
            },
          },
        },
        responses: {
          "202": {
            description: "Request delivered to at least one configured admin.",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["status", "ticketId"],
                  properties: {
                    status: { const: "accepted" },
                    ticketId: { type: "string", pattern: "^[A-F0-9]{8}$" },
                    duplicate: { type: "boolean" },
                  },
                },
              },
            },
          },
          "400": { $ref: "#/components/responses/ApiError" },
          "401": { $ref: "#/components/responses/ApiError" },
          "404": { $ref: "#/components/responses/ApiError" },
          "405": { $ref: "#/components/responses/ApiError" },
          "409": { $ref: "#/components/responses/ApiError" },
          "413": { $ref: "#/components/responses/ApiError" },
          "415": { $ref: "#/components/responses/ApiError" },
          "429": {
            description: "Per-process request limit exceeded.",
            headers: {
              "Retry-After": {
                description: "Seconds before retrying.",
                schema: { type: "integer", example: 60 },
              },
            },
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ApiError" },
              },
            },
          },
          "502": { $ref: "#/components/responses/ApiError" },
          "503": { $ref: "#/components/responses/ApiError" },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      BearerAuth: {
        type: "http",
        scheme: "bearer",
      },
    },
    schemas: {
      ApiError: {
        type: "object",
        required: ["error"],
        properties: {
          error: { type: "string" },
        },
      },
    },
    responses: {
      ApiError: {
        description: "The request was rejected or could not be delivered.",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ApiError" },
          },
        },
      },
    },
  },
};
