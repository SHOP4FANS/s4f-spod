import { defineRouteConfig } from "@medusajs/admin-sdk";
import { ChatBubbleLeftRight, Trash, Spinner } from "@medusajs/icons";
import {
  Button,
  Container,
  Heading,
  Text,
  toast,
  Badge,
  Table,
  IconButton,
} from "@medusajs/ui";
import { useState, useEffect, useCallback } from "react";

type Subscription = {
  id: string;
  eventType: string;
  url: string;
};

const SpreadconnectPage = () => {
  const [isRegistering, setIsRegistering] = useState(false);
  const [isFetching, setIsFetching] = useState(true);

  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);

  const fetchSubscriptions = useCallback(async () => {
    if (!deletingId) setIsFetching(true);

    try {
      const response = await fetch("/admin/spreadconnect/hooks");

      if (!response.ok) {
        throw new Error("Failed to fetch subscriptions");
      }

      const data = await response.json();
      setSubscriptions(data.subscriptions || []);
    } catch (e) {
      toast.error("Error", {
        description: "Could not load active webhooks.",
      });
      console.error(e);
    } finally {
      setIsFetching(false);
    }
  }, [deletingId]);

  useEffect(() => {
    fetchSubscriptions();
  }, []);

  const handleRegister = async () => {
    setIsRegistering(true);
    try {
      const response = await fetch("/admin/spreadconnect/hooks/register", {
        method: "POST",
      });

      if (!response.ok) {
        throw new Error("Network response was not ok");
      }

      toast.success("Success", {
        description: "Webhooks successfully registered!",
      });

      await fetchSubscriptions();
    } catch (e) {
      toast.error("Error", {
        description: "Failed to register webhooks. Check console.",
      });
      console.error(e);
    } finally {
      setIsRegistering(false);
    }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      const response = await fetch(`/admin/spreadconnect/hooks/${id}`, {
        method: "DELETE",
      });

      if (!response.ok) {
        throw new Error("Failed to delete webhook");
      }

      toast.success("Deleted", {
        description: "Webhook successfully removed.",
      });

      await fetchSubscriptions();
    } catch (e) {
      toast.error("Error", {
        description: "Could not delete webhook. Check console.",
      });
      console.error(e);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <Container className="p-8 gap-y-6 flex flex-col max-w-[1000px] h-fit">
      {/* HEADER */}
      <div className="flex items-center justify-between border-b pb-6">
        <div>
          <Heading level="h1">SHOP4FANS Spreadconnect Plugin</Heading>
          <Text className="text-ui-fg-subtle mt-2">
            Manage connection to spreadconnect print-on-demand integration.
          </Text>
        </div>
        <Badge color="blue">v1.0.0</Badge>
      </div>

      {/* CONFIG BOX */}
      <div className="flex flex-col gap-4 bg-ui-bg-subtle p-6 rounded-lg border border-ui-border-base">
        <div className="flex justify-between items-center">
          <div>
            <Heading level="h2">Webhook Configuration</Heading>
            <Text className="text-ui-fg-muted text-small">
              Register the needed webhooks to sync products and orders.
            </Text>
          </div>
          <Button
            variant="primary"
            onClick={handleRegister}
            isLoading={isRegistering}
          >
            Register Webhooks
          </Button>
        </div>
      </div>

      {/* TABLE SECTION */}
      <div className="flex flex-col gap-4">
        <Heading level="h2">Active Subscriptions</Heading>

        {isFetching && !deletingId ? (
          <div className="flex items-center justify-center p-8 text-ui-fg-muted">
            <Spinner className="animate-spin mr-2" /> Loading webhooks...
          </div>
        ) : subscriptions.length === 0 ? (
          <Container className="flex items-center justify-center p-8 text-ui-fg-muted bg-ui-bg-subtle border-dashed">
            No active webhooks found. Please register them above.
          </Container>
        ) : (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Event Type</Table.HeaderCell>
                <Table.HeaderCell>Target URL</Table.HeaderCell>
                <Table.HeaderCell>ID</Table.HeaderCell>
                <Table.HeaderCell className="text-right">
                  Actions
                </Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {subscriptions.map((sub) => (
                <Table.Row key={sub.id}>
                  <Table.Cell>
                    <Badge size="small">{sub.eventType}</Badge>
                  </Table.Cell>
                  <Table.Cell
                    className="text-ui-fg-subtle max-w-[300px] truncate"
                    title={sub.url}
                  >
                    {sub.url}
                  </Table.Cell>
                  <Table.Cell className="text-ui-fg-muted font-mono text-small">
                    {sub.id}
                  </Table.Cell>
                  <Table.Cell className="text-right">
                    <IconButton
                      variant="transparent"
                      className="text-ui-fg-muted hover:text-ui-fg-error"
                      onClick={() => handleDelete(sub.id)}
                      isLoading={deletingId === sub.id}
                      disabled={deletingId !== null}
                    >
                      <Trash />
                    </IconButton>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        )}
      </div>
    </Container>
  );
};

export const config = defineRouteConfig({
  label: "Spreadconnect",
  icon: ChatBubbleLeftRight,
});

export default SpreadconnectPage;
