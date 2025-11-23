-- Add DELETE policies for deliveries table
CREATE POLICY "Allow public delete on deliveries" 
ON public.deliveries 
FOR DELETE 
USING (true);

-- Add DELETE policy for routes table
CREATE POLICY "Allow public delete on routes" 
ON public.routes 
FOR DELETE 
USING (true);