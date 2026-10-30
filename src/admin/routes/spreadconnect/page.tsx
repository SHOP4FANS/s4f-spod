import { defineRouteConfig } from "@medusajs/admin-sdk";
import { ChatBubbleLeftRight, Spinner, Trash } from "@medusajs/icons";
import { Badge, Button, Container, Heading, IconButton, Table, Text, toast } from "@medusajs/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Subscription } from "spreadconnect-js-sdk";
import type { WebhookRegistrationResult } from "../../../workflows/webhooks/register-webhooks";
import { sdk } from "../../lib/client";

const queryKey = ["spreadconnect", "webhooks"];

const SpreadconnectPage = () => {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey });
  const subscriptions = useQuery({
    queryKey,
    queryFn: () =>
      sdk.client.fetch<{ subscriptions: Subscription[] }>("/admin/spreadconnect/hooks"),
  });
  const register = useMutation({
    mutationFn: () =>
      sdk.client.fetch<{ data: WebhookRegistrationResult[] }>(
        "/admin/spreadconnect/hooks/register",
        { method: "POST" },
      ),
    onSuccess: async ({ data }) => {
      const failures = data.filter((entry) => entry.status === "failed");
      if (failures.length) {
        toast.error("Some webhooks could not be registered", {
          description: failures.map((entry) => entry.event).join(", "),
        });
      } else {
        toast.success("Webhooks are registered");
      }
      await refresh();
    },
    onError: (error: Error) =>
      toast.error("Webhook registration failed", { description: error.message }),
  });
  const remove = useMutation({
    mutationFn: (id: number) =>
      sdk.client.fetch(`/admin/spreadconnect/hooks/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      toast.success("Webhook removed");
      await refresh();
    },
    onError: (error: Error) =>
      toast.error("Webhook deletion failed", { description: error.message }),
  });
  const busy = register.isPending || remove.isPending;
  const failures = register.data?.data.filter((entry) => entry.status === "failed") ?? [];

  return (
    <Container className="flex flex-col gap-6 px-6 py-4">
      <div className="flex items-center justify-between">
        <div>
          <Heading level="h1">Spreadconnect</Heading>
          <Text className="text-ui-fg-subtle">Manage product, order, and shipment webhooks.</Text>
        </div>
        <Button
          size="small"
          onClick={() => register.mutate()}
          disabled={busy}
          isLoading={register.isPending}
        >
          Register webhooks
        </Button>
      </div>
      {failures.length > 0 && (
        <Text className="text-ui-fg-error">
          Registration failed for {failures.map((entry) => entry.event).join(", ")}. Select Register
          webhooks to retry.
        </Text>
      )}
      {subscriptions.isPending ? (
        <div className="flex items-center gap-2">
          <Spinner className="animate-spin" />
          <Text>Loading webhooks…</Text>
        </div>
      ) : subscriptions.isError ? (
        <div className="flex items-center gap-3">
          <Text className="text-ui-fg-error">Could not load webhooks.</Text>
          <Button size="small" variant="secondary" onClick={() => subscriptions.refetch()}>
            Retry
          </Button>
        </div>
      ) : subscriptions.data.subscriptions.length === 0 ? (
        <Text>No webhooks are registered.</Text>
      ) : (
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>Event</Table.HeaderCell>
              <Table.HeaderCell>URL</Table.HeaderCell>
              <Table.HeaderCell>ID</Table.HeaderCell>
              <Table.HeaderCell>Actions</Table.HeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {subscriptions.data.subscriptions.map((subscription) => (
              <Table.Row key={subscription.id ?? `${subscription.eventType}:${subscription.url}`}>
                <Table.Cell>
                  <Badge size="small">{subscription.eventType}</Badge>
                </Table.Cell>
                <Table.Cell>{subscription.url}</Table.Cell>
                <Table.Cell>{subscription.id}</Table.Cell>
                <Table.Cell>
                  <IconButton
                    size="small"
                    variant="transparent"
                    aria-label={`Delete ${subscription.eventType} webhook`}
                    disabled={busy || subscription.id === undefined}
                    isLoading={remove.isPending && remove.variables === subscription.id}
                    onClick={() => {
                      if (subscription.id !== undefined) remove.mutate(subscription.id);
                    }}
                  >
                    <Trash />
                  </IconButton>
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      )}
    </Container>
  );
};

export const config = defineRouteConfig({ label: "Spreadconnect", icon: ChatBubbleLeftRight });
export default SpreadconnectPage;
