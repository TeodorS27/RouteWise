import { CourierMap } from "@/components/CourierMap";
import { useEffect } from "react";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";

const Index = () => {
  const { toast } = useToast();

  useEffect(() => {
    // Disabled OSM fetching - using local data only
    // OSM data causes geometry rendering issues
  }, [toast]);

  return <CourierMap />;
};

export default Index;
