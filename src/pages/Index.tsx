import { CourierMap } from "@/components/CourierMap";
import { useEffect } from "react";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";

const Index = () => {
  const { toast } = useToast();

  useEffect(() => {
    const fetchAndUpdateZones = async () => {
      try {
        // FORCE REFRESH: Clear old zone data to ensure we use the latest
        localStorage.removeItem('ljubljanaZonesOSM');
        
        console.log('Fetching Ljubljana zones from OpenStreetMap...');
        const { data, error } = await supabase.functions.invoke('fetch-ljubljana-zones');
        
        if (error) throw error;
        
        if (data?.success && data?.zones?.length > 0) {
          console.log(`Successfully fetched ${data.zones.length} zones from OpenStreetMap`);
          console.log(`Zone 0 has ${data.zones[0].coordinates[0].length} coordinate points`);
          // Store in localStorage for the map component to use
          localStorage.setItem('ljubljanaZonesOSM', JSON.stringify(data.zones));
          toast({
            title: "Zone Data Updated",
            description: `Loaded ${data.zones.length} accurate zone boundaries from OpenStreetMap`,
          });
        }
      } catch (error) {
        console.error('Error fetching zones:', error);
        toast({
          title: "Using Approximate Zones",
          description: "Could not fetch live zone data, using approximate boundaries",
          variant: "destructive",
        });
      }
    };

    // Fetch zones on mount (only once)
    fetchAndUpdateZones();
  }, [toast]);

  return <CourierMap />;
};

export default Index;
