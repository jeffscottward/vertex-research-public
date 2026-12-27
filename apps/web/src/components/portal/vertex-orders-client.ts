"use client";

import { type ApiClient, createApiClient } from "@darkfactory/api";
import { runWithOrderStepUp } from "./use-order-step-up.ts";

// Owner order screen calls (vertexOrders.*). Every submit/cancel needs the confirm token from the
// matching preview call; the server refuses anything else.
export type VertexOrdersGateway = Readonly<{
  status: ApiClient["vertexOrders"]["status"];
  preview: ApiClient["vertexOrders"]["preview"];
  submit: ApiClient["vertexOrders"]["submit"];
  comboPreview: ApiClient["vertexOrders"]["comboPreview"];
  comboSubmit: ApiClient["vertexOrders"]["comboSubmit"];
  cancelPreview: ApiClient["vertexOrders"]["cancelPreview"];
  cancelSubmit: ApiClient["vertexOrders"]["cancelSubmit"];
  marketCheck: ApiClient["vertexOrders"]["marketCheck"];
}>;

export const createBrowserVertexOrdersGateway = (): VertexOrdersGateway => {
  let client: ApiClient | undefined;
  const orders = () => {
    client ??= createApiClient({ baseUrl: window.location.origin });
    return client.vertexOrders;
  };
  return Object.freeze({
    cancelPreview: (input) => orders().cancelPreview(input),
    cancelSubmit: (input) =>
      runWithOrderStepUp(() => orders().cancelSubmit(input)),
    comboPreview: (input) => orders().comboPreview(input),
    comboSubmit: (input) =>
      runWithOrderStepUp(() => orders().comboSubmit(input)),
    marketCheck: (input) => orders().marketCheck(input),
    preview: (input) => orders().preview(input),
    status: (input, options) => orders().status(input, options),
    submit: (input) => runWithOrderStepUp(() => orders().submit(input)),
  });
};

// Shows the server's message (rule reasons, rate limit, confirm expiry) to the owner.
export const orderErrorMessage = (error: unknown): string => {
  const message =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "message")
      : undefined;
  return typeof message === "string" && message.trim() !== ""
    ? message
    : "Request failed";
};
