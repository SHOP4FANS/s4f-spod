import { defineRouteConfig } from "@medusajs/admin-sdk";
import { ChatBubbleLeftRight } from "@medusajs/icons";
import { Button, Container, Heading, Text, toast, Badge } from "@medusajs/ui";
import { useState } from "react";

const SpreadconnectPage = () => {
  const [isLoading, setIsLoading] = useState(false);

  const handleRegister = async () => {
    setIsLoading(true);
    try {
      const response = await fetch("/admin/spreadconnect/register", {
        method: "POST",
      });

      if (!response.ok) {
        console.log("Hier ist was kapott");
        throw new Error("Network response was not ok");
      }

      toast.success("Success", {
        description: "Webhooks successfully registered!",
      });
    } catch (e) {
      toast.error("Error", {
        description: "Failed to register webhooks. Check console.",
      });
      console.error(e);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Container className="p-8 gap-y-6 flex flex-col max-w-[800px] h-fit">
      <div className="flex items-center justify-between border-b pb-6">
        <div>
          <Heading level="h1">SHOP4FANS Spreadconnect Plugin</Heading>
          <Text className="text-ui-fg-subtle mt-2">
            Manage connection to spreadconnect print-on-demand integration.
          </Text>
        </div>
        <Badge color="blue">v1.0.0</Badge>
      </div>

      <div className="flex flex-col gap-4 bg-ui-bg-subtle p-6 rounded-lg border border-ui-border-base">
        <Heading level="h2">Webhook Configuration</Heading>
        <Text className="text-ui-fg-muted text-small">
          Register the needed webhooks for full function.
        </Text>

        <div className="flex items-center gap-4 mt-2">
          <Button
            variant="primary"
            onClick={handleRegister}
            isLoading={isLoading}
          >
            Register Webhooks now
          </Button>
        </div>
      </div>
    </Container>
  );
};

export const config = defineRouteConfig({
  label: "Spreadconnect",
  icon: ChatBubbleLeftRight,
});

export default SpreadconnectPage;
