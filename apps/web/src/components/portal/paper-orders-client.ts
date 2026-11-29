"use client";

import { type ApiClient, createApiClient } from "@darkfactory/api";

// Isolated paper-only order client (paperOrders.*). Never touches live IBKR orders.
export type PaperOrdersGateway = Readonly<{
  status: ApiClient["paperOrders"]["status"];
  preview: ApiClient["paperOrders"]["preview"];
  submit: ApiClient["paperOrders"]["submit"];
  comboPreview: ApiClient["paperOrders"]["comboPreview"];
  comboSubmit: ApiClient["paperOrders"]["comboSubmit"];
  fill: ApiClient["paperOrders"]["fill"];
  cancel: ApiClient["paperOrders"]["cancel"];
  reset: ApiClient["paperOrders"]["reset"];
}>;

export const createBrowserPaperOrdersGateway = (): PaperOrdersGateway => {
  let client: ApiClient | undefined;
  const paper = () => {
    client ??= createApiClient({ baseUrl: window.location.origin });
    return client.paperOrders;
  };
  return Object.freeze({
    status: (input, options) => paper().status(input, options),
    preview: (input) => paper().preview(input),
    submit: (input) => paper().submit(input),
    comboPreview: (input) => paper().comboPreview(input),
    comboSubmit: (input) => paper().comboSubmit(input),
    fill: (input) => paper().fill(input),
    cancel: (input) => paper().cancel(input),
    reset: (input) => paper().reset(input),
  });
};

export const paperOrderErrorMessage = (error: unknown): string => {
  const message =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "message")
      : undefined;
  return typeof message === "string" && message.trim() !== ""
    ? message
    : "Paper order request failed";
};
